#!/usr/bin/env bash
# Generates short sample clips for the mock source (needs ffmpeg).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p media
FONT=$(fc-match -f '%{file}' 'DejaVu Sans:bold' 2>/dev/null || true)
clip() { # id label hue
  local out="media/$1.mp4"
  [ -f "$out" ] && return
  ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=640x360:rate=24:duration=12" \
    -f lavfi -i "sine=frequency=330:duration=12" \
    -vf "hue=h=$3:s=0.6,drawtext=${FONT:+fontfile=$FONT:}text='$2':fontsize=34:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=12:x=(w-tw)/2:y=h-80" \
    -c:v libx264 -preset veryfast -crf 32 -pix_fmt yuv420p -c:a aac -b:a 48k -movflags +faststart "$out"
}
clip backyard-odyssey "Backyard Odyssey" 140
clip lake-days "Lake Days" 200
clip night-shift-diner "Night Shift Diner" 20
clip the-long-drive "The Long Drive" 40
clip paper-planets "Paper Planets" 270
clip summer-vlogs-s1e1 "Summer Vlogs 1 - Day One" 90
clip summer-vlogs-s1e2 "Summer Vlogs 2 - The Storm" 90
clip summer-vlogs-s1e3 "Summer Vlogs 3 - Going Home" 90
# One HLS version, to show the hls stream type.
if [ ! -f media/backyard-odyssey/master.m3u8 ]; then
  mkdir -p media/backyard-odyssey
  ffmpeg -loglevel error -y -i media/backyard-odyssey.mp4 -c copy -hls_time 4 -hls_playlist_type vod media/backyard-odyssey/master.m3u8
fi
# English subtitles for one film.
mkdir -p subs
cat > subs/backyard-odyssey.en.vtt <<VTT
WEBVTT

00:00:01.000 --> 00:00:04.000
It's going to be a long night.

00:00:05.000 --> 00:00:09.000
Did you hear that?
VTT
echo "Sample media ready in $(pwd)/media"
