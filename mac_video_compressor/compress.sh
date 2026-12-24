#!/bin/bash
# usage: compress.sh INPUT WORKDIR  (writes WORKDIR/progress, then WORKDIR/result)
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
f=$1; work=$2
fail() { echo "FAIL $1" > "$work/result"; exit 1; }
command -v ffmpeg >/dev/null || fail "ffmpeg not found"
base=${f%.*}
out="${base}_small.mov"
n=2
while [ -e "$out" ]; do out="${base}_small_$n.mov"; n=$((n+1)); done
# map audio tracks ffmpeg can copy (iPhone spatial audio track may be unreadable)
maps=()
while IFS=, read -r idx codec; do
  case $codec in ""|unknown|none) ;; *) maps+=(-map "0:$idx") ;; esac
done < <(ffprobe -v error -select_streams a -show_entries stream=index,codec_name -of csv=p=0 "$f")
tmp=$(mktemp -d "${f%/*}/.compress.XXXXXX") || fail "cannot write next to the video"
pid=
trap 'rm -rf "$tmp"' EXIT
trap '[ -n "$pid" ] && kill $pid && wait $pid; exit 1' TERM INT
ffmpeg -nostdin -v error -progress "$work/progress" -i "$f" -map 0:V:0 "${maps[@]}" -c:v libx265 -crf 24 -tag:v hvc1 -c:a copy "$tmp/out.mov" 2> "$work/log" &
pid=$!
wait $pid && mv -n "$tmp/out.mov" "$out" || fail "$(tail -n 1 "$work/log")"
echo "OK ${out##*/}" > "$work/result"
