#!/usr/bin/env bash
# Start the Social Fetcher backend on 127.0.0.1 (local only).
set -euo pipefail
cd "$(dirname "$0")"
PORT="${SF_PORT:-8765}"

# Restarting: stop an earlier Social Fetcher server on this port (never any other program).
for pid in $(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null || true); do
  if ps -o command= -p "$pid" | grep -q "uvicorn app.main:app"; then
    echo "Stopping previous Social Fetcher server (pid $pid)"
    kill "$pid"
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  else
    echo "Port $PORT is used by another program: $(ps -o command= -p "$pid")" >&2
    exit 1
  fi
done

exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT"
