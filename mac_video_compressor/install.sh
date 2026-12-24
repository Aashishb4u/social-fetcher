#!/bin/bash
# Installs the "Compress video" Finder action. Safe to run again.
set -e
cd "$(dirname "$0")"
[ "$(uname)" = Darwin ] || { echo "This tool is for macOS only."; exit 1; }
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH

if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
  if ! command -v brew >/dev/null; then
    echo "Installing Homebrew (it will ask for your Mac password)..."
    script=$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)
    /bin/bash -c "$script"
  fi
  echo "Installing ffmpeg..."
  brew install ffmpeg
fi
# check the output, not a pipe to grep -q, so ffmpeg is never cut off mid-write
case $(ffmpeg -hide_banner -encoders 2>/dev/null) in
  *libx265*) ;;
  *) echo "Your ffmpeg has no libx265 encoder. Run: brew install ffmpeg"; exit 1 ;;
esac

app="$HOME/Applications/Compress Video.app"
workflow="$HOME/Library/Services/Compress video.workflow"
mkdir -p "$HOME/Applications" "$HOME/Library/Services"

rm -rf "$app" "$workflow"
osacompile -o "$app" app.applescript
cp compress.sh "$app/Contents/Resources/"
plutil -replace CFBundleIdentifier -string local.compress-video "$app/Contents/Info.plist"
codesign --force -s - "$app"
cp -R "Compress video.workflow" "$workflow"

/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
/System/Library/CoreServices/pbs -update

echo
echo "Installed. In Finder, right-click a video > Quick Actions > Compress video."
