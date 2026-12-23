#!/usr/bin/env bash
# One-shot setup for Social Fetcher: system tools, Python env, and a background server that
# starts at login. Safe to run again. Flags: --status  --uninstall  --prefetch-model
#   SF_WHISPER_MODEL=small ./install.sh   use a smaller, faster model (default: large-v3-turbo)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
BACKEND="$ROOT/backend"
PORT="${SF_PORT:-8765}"
LABEL="${SF_SERVICE_LABEL:-com.socialfetcher.backend}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UNIT="$HOME/.config/systemd/user/social-fetcher.service"
LOG="$HOME/Library/Logs/social-fetcher.log"
ACTION=install PREFETCH=0
for a in "$@"; do
  case "$a" in
    --uninstall) ACTION=uninstall ;;
    --status) ACTION=status ;;
    --prefetch-model) PREFETCH=1 ;;
    -h|--help) sed -n 2,4p "$0"; exit 0 ;;
    *) echo "Unknown option: $a" >&2; exit 2 ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
OS="$(uname -s)"
healthy() { curl -fs "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }

# ---- status / uninstall ---------------------------------------------------------------
if [ "$ACTION" = status ]; then
  if healthy; then echo "Backend is running: $(curl -s "http://127.0.0.1:$PORT/health")"; else echo "Backend is NOT running on port $PORT"; exit 1; fi
  exit 0
fi
if [ "$ACTION" = uninstall ]; then
  if [ "$OS" = Darwin ]; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
  elif have systemctl; then
    systemctl --user disable --now social-fetcher.service 2>/dev/null || true
    rm -f "$UNIT"
  fi
  echo "Background server removed. Your data (backend/data) and the Python env were left in place."
  exit 0
fi

# ---- system tools ---------------------------------------------------------------------
pkg_hint() {  # Linux: print the install command instead of guessing sudo rights
  if have apt-get; then echo "sudo apt-get install -y $1"
  elif have dnf; then echo "sudo dnf install -y $1"
  elif have pacman; then echo "sudo pacman -S --noconfirm $1"
  else echo "install: $1"; fi
}
need() {  # need <command> <brew formula> <linux packages>
  have "$1" && return 0
  say "Installing $1"
  if [ "$OS" = Darwin ]; then
    have brew || { echo "MISSING: Homebrew. Install it from https://brew.sh, then run ./install.sh again." >&2; exit 1; }
    brew install "$2"
  else
    echo "MISSING: $1. Run this, then run ./install.sh again:  $(pkg_hint "$3")" >&2; exit 1
  fi
}

find_python() {  # faster-whisper and friends have wheels for 3.10-3.13 only
  for c in python3.13 python3.12 python3.11 python3.10 python3; do
    have "$c" || continue
    if "$c" -c 'import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] < (3,14) else 1)' 2>/dev/null; then echo "$c"; return 0; fi
  done
  return 1
}

say "Checking system tools"
PY="$(find_python || true)"
if [ -z "$PY" ]; then
  if [ "$OS" = Darwin ]; then need python3.13 python@3.13 python3; PY="$(find_python)"
  else echo "MISSING: Python 3.10-3.13. Run:  $(pkg_hint python3-venv)" >&2; exit 1; fi
fi
echo "Python: $($PY --version) ($PY)"
need ffmpeg ffmpeg ffmpeg
have ffprobe || { echo "ffprobe missing (it ships with ffmpeg). Reinstall ffmpeg." >&2; exit 1; }
# Deno lets yt-dlp solve YouTube's challenges. Optional: everything else works without it.
if ! have deno; then
  if [ "$OS" = Darwin ] && have brew; then brew install deno || echo "WARNING: deno not installed; YouTube may fail."
  else echo "NOTE: deno not found. YouTube downloads need it (https://deno.com)."; fi
fi

# ---- Python environment ---------------------------------------------------------------
say "Setting up the Python environment (first run takes a few minutes)"
if [ -x "$BACKEND/.venv/bin/python" ] && ! "$BACKEND/.venv/bin/python" -c 'import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] < (3,14) else 1)'; then
  rm -rf "$BACKEND/.venv"   # built with an unsupported Python
fi
[ -x "$BACKEND/.venv/bin/python" ] || "$PY" -m venv "$BACKEND/.venv"
"$BACKEND/.venv/bin/python" -m pip install -q --upgrade pip
"$BACKEND/.venv/bin/python" -m pip install -q -r "$BACKEND/requirements.txt"

if [ "$PREFETCH" = 1 ]; then
  say "Downloading the Whisper model now (otherwise the first transcription does it)"
  (cd "$BACKEND" && SF_WHISPER_MODEL="${SF_WHISPER_MODEL:-large-v3-turbo}" .venv/bin/python -c \
    "from app import transcriber; transcriber.get_model()")
fi

# ---- background server ----------------------------------------------------------------
stop_manual_server() {  # an earlier ./backend/run.sh on this port (ours only, never other programs)
  for pid in $(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null || true); do
    if ps -o command= -p "$pid" | grep -q "uvicorn app.main:app"; then kill "$pid" 2>/dev/null || true; sleep 1; fi
  done
}
SVC_PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.deno/bin"
ENV_MODEL="${SF_WHISPER_MODEL:-}"

say "Starting the server in the background (port $PORT)"
if [ "$OS" = Darwin ]; then
  mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  # bootout returns before the old server has exited, and bootstrap fails (error 5) until it has
  for _ in $(seq 1 30); do launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break; sleep 1; done
  stop_manual_server
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$BACKEND/.venv/bin/uvicorn</string><string>app.main:app</string>
    <string>--host</string><string>127.0.0.1</string><string>--port</string><string>$PORT</string>
  </array>
  <key>WorkingDirectory</key><string>$BACKEND</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$SVC_PATH</string>
    ${ENV_MODEL:+<key>SF_WHISPER_MODEL</key><string>$ENV_MODEL</string>}
  </dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string><key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
EOF
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  launchctl kickstart -k "gui/$(id -u)/$LABEL" 2>/dev/null || true
elif have systemctl && systemctl --user show-environment >/dev/null 2>&1; then
  mkdir -p "$(dirname "$UNIT")"
  stop_manual_server
  cat > "$UNIT" <<EOF
[Unit]
Description=Social Fetcher backend
[Service]
WorkingDirectory=$BACKEND
Environment=PATH=$SVC_PATH:$PATH
${ENV_MODEL:+Environment=SF_WHISPER_MODEL=$ENV_MODEL}
ExecStart=$BACKEND/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port $PORT
Restart=always
[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload && systemctl --user enable --now social-fetcher.service
else
  stop_manual_server
  (cd "$BACKEND" && nohup .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT" >"$ROOT/server.log" 2>&1 &)
  echo "NOTE: no service manager found. The server runs now but will not restart after a reboot (use ./backend/run.sh)."
fi

for _ in $(seq 1 60); do healthy && break; sleep 1; done
if ! healthy; then echo "Server did not start. Log: ${LOG}" >&2; [ -f "$LOG" ] && tail -n 20 "$LOG" >&2; exit 1; fi
echo "Backend is running: $(curl -s "http://127.0.0.1:$PORT/health")"

# ---- the one manual step --------------------------------------------------------------
EXT="$ROOT/extension"
have pbcopy && printf '%s' "$EXT" | pbcopy
say "Last step (Chrome does not allow this to be automated)"
cat <<EOF
  1. Open  chrome://extensions   and switch on "Developer mode" (top right).
  2. Click "Load unpacked" and choose this folder:
       $EXT
     (the path is already on your clipboard)
  3. Pin the Social Fetcher icon, open any Instagram/X/LinkedIn/Pinterest/YouTube page, and hover a video.
EOF
[ "$OS" = Darwin ] && [ -z "${SF_NO_OPEN:-}" ] && open -a "Google Chrome" "chrome://extensions" 2>/dev/null || true
