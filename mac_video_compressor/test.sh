#!/bin/bash
# Self-check for compress.sh on a generated clip.
set -e
cd "$(dirname "$0")"
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir "$t/work" "$t/my videos"
ffmpeg -v error -f lavfi -i testsrc=d=1:s=320x240 -f lavfi -i sine=d=1 -c:v libx264 -c:a aac -shortest "$t/my videos/a b.mov"

bash compress.sh "$t/my videos/a b.mov" "$t/work"
grep -qx "OK a b_small.mov" "$t/work/result"
bash compress.sh "$t/my videos/a b.mov" "$t/work"
grep -qx "OK a b_small_2.mov" "$t/work/result"   # never overwrites

echo junk > "$t/my videos/bad.mov"
! bash compress.sh "$t/my videos/bad.mov" "$t/work"
grep -q "^FAIL" "$t/work/result"
[ -z "$(find "$t/my videos" -name '*bad_small*' -o -name '.compress.*')" ]   # no leftovers
echo PASS
