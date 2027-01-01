#!/bin/bash
# Writes the fixtures beside this script again, into the folder given.
set -e
cd "${1:?folder}"
grey() { ffmpeg -v error -y -f lavfi -i "color=c=gray:s=$1:r=10:d=$2" "${@:3}"; }
plain="-map_metadata -1 -fflags +bitexact -flags:v +bitexact"
grey 7680x4320 0.3 -c:v libx264 -preset veryslow -crf 40 -pix_fmt yuv420p $plain h264_8k.mp4
grey 7680x4320 0.3 -c:v libx265 -crf 40 -pix_fmt yuv420p -tag:v hvc1 -x265-params log-level=error $plain hevc_8k.mp4
grey 3840x2160 0.3 -c:v libx265 -crf 40 -pix_fmt yuv444p10le -tag:v hvc1 -x265-params log-level=error $plain hevc_4k_444_10.mp4
grey 7680x4320 0.3 -c:v libvpx-vp9 -crf 50 -b:v 0 -cpu-used 8 $plain vp9_8k.webm
grey 7680x4320 0.3 -c:v libaom-av1 -crf 50 -cpu-used 8 $plain av1_8k.mp4
grey 1280x720 0.3 -c:v libx264 -crf 40 -pix_fmt yuv420p $plain h264_720p.mp4
# its streams only show while it is read
ffmpeg -v error -y -i h264_8k.mp4 -c copy $plain h264_8k.flv
# songs
song() { ffmpeg -v error -y -f lavfi -i sine=r=48000:d=0.2 -map_metadata -1 -fflags +bitexact -flags:a +bitexact "$@"; }
song -c:a aac song_aac.m4a
song -c:a alac song_alac.m4a
song -c:a flac song_flac.flac
song -c:a libmp3lame song_mp3.mp3
song -c:a libopus song_opus.ogg
song -c:a libvorbis song_vorbis.ogg
# 8K pictures of which 320x240 are shown (.mpegts, because knip takes .ts for TypeScript)
crop=crop_right=7360:crop_bottom=4080
ffmpeg -v error -y -i h264_8k.mp4 -c copy -bsf:v h264_metadata=$crop $plain h264_cropped.mp4
ffmpeg -v error -y -i h264_8k.mp4 -c copy -bsf:v h264_mp4toannexb,h264_metadata=$crop -f mpegts $plain h264_cropped.mpegts
ffmpeg -v error -y -i hevc_8k.mp4 -c copy -bsf:v hevc_mp4toannexb,hevc_metadata=$crop -f mpegts $plain hevc_cropped.mpegts
# twenty 4K pictures are missing; the decoder makes one for each of the last sixteen
grey 3840x2160 1 -r 25 -c:v libx264 -preset veryfast -crf 40 -pix_fmt yuv420p \
  -x264-params ref=16:bframes=0:keyint=99:scenecut=0:mbtree=0:rc-lookahead=0 $plain /tmp/all.mp4
ffmpeg -v error -y -i /tmp/all.mp4 -c copy -bsf:v "noise=drop='between(n,1,20)',h264_mp4toannexb" -f mpegts $plain h264_missing.mpegts
# the size changes in the stream
grey 320x180 0.2 -c:v libx264 -crf 40 -pix_fmt yuv420p -muxdelay 0 $plain /tmp/a.ts
grey 3840x2160 0.3 -c:v libx264 -preset veryslow -crf 40 -pix_fmt yuv420p -muxdelay 0 $plain /tmp/b.ts
cat /tmp/a.ts /tmp/b.ts > h264_grows.mpegts
# photos
ffmpeg -v error -y -f lavfi -i color=c=gray:s=4032x3024 -frames:v 1 /tmp/p.png
ffmpeg -v error -y -f lavfi -i color=c=gray:s=4032x3024 -frames:v 1 -pix_fmt rgb48be /tmp/p16.png
heif-enc -q 40 /tmp/p.png -o heic_420.heic >/dev/null 2>&1
heif-enc -q 40 -b 10 -p chroma=444 /tmp/p16.png -o heic_444_10.heic >/dev/null 2>&1
heif-enc -A -q 40 -b 12 -p chroma=444 /tmp/p16.png -o avif_444_12.avif >/dev/null 2>&1
# a small picture with 250 MB of compressed metadata
box() { printf "%08x" $(($(stat -c %s "$2") + 8)) | sed 's/../\\x&/g' | xargs -0 printf "%b"; printf %s "$1"; cat "$2"; }
ffmpeg -v error -y -f lavfi -i color=c=gray:s=64x48 -frames:v 1 /tmp/s.png
cjxl /tmp/s.png /tmp/s.jxl --container=0 >/dev/null 2>&1
(printf Exif; head -c 250000000 /dev/zero | brotli -q 5 -c) > /tmp/exif.br
(printf '\0\0\0\x0cJXL \r\n\x87\n\0\0\0\x14ftypjxl \0\0\0\0jxl '; box brob /tmp/exif.br; box jxlc /tmp/s.jxl) > jxl_compressed.jxl
ls -l
