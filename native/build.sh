#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
root=$(pwd -P)
commit=711a7e0d6e0385b75f21b073873561b4479588c9
archive=downloads/deckard-9.1-p2.4.tar.gz
source="$root/src/deckard-ffmpeg-$commit"
mkdir -p downloads src build notices
if [[ ! -e "$archive" ]]; then
  curl -fsSL --retry 2 "https://codeload.github.com/timsoret/deckard-ffmpeg/tar.gz/$commit" -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "227e45613ae1ca28697ee5ec7359b1cda0642f7f53b402e2c884c0bea7093710  $archive" | shasum -a 256 -c -
if [[ ! -d "$source" ]]; then
  tar -xzf "$archive" -C src
fi
python3 - "$archive" <<'PY'
import pathlib
import sys
import tarfile

with tarfile.open(sys.argv[1]) as archive:
    for member in archive:
        if member.isfile() and (pathlib.Path("src") / member.name).read_bytes() != archive.extractfile(member).read():
            sys.exit(f"Source differs from pinned release: {member.name}")
PY
cp "$source"/{COPYING.LGPLv2.1,LICENSE.md,CREDITS,README.md,DECKARD.md} notices/
cd build
export TMPDIR="$PWD"
"$source/configure" --prefix="$root" \
  --enable-shared --disable-static --disable-debug --disable-doc \
  --disable-gpl --disable-version3 --disable-nonfree \
  --disable-avdevice --disable-network --disable-everything \
  --enable-ffmpeg --enable-ffprobe --disable-ffplay --enable-zlib --enable-videotoolbox \
  --enable-protocol=file,pipe \
  --enable-decoder=h264,hevc,mjpeg,mpeg4,prores,png,rawvideo,wrapped_avframe,aac,mp3,pcm_s16le \
  --enable-encoder=rawvideo,wrapped_avframe,png,mjpeg,mpeg4,h264_videotoolbox,aac,pcm_s16le \
  --enable-demuxer=mov,matroska,rawvideo,image2,image2pipe,png_pipe,jpeg_pipe,wav \
  --enable-muxer=mp4,mov,matroska,rawvideo,null,image2,image2pipe,framehash,framemd5,hash,md5,wav \
  --enable-parser=h264,hevc,mpeg4video,mjpeg,png,aac,mpegaudio \
  --enable-filter=scale,format,null,trim,setpts,settb,split,concat,select,fps,setsar,setdar,crop,pad,overlay,hflip,vflip,transpose,fade,xfade,tpad,reverse,showinfo,drawbox,color,testsrc,testsrc2,anull,atrim,asetpts,asplit,aresample,aformat,afade,volume,amix,anullsrc
make -j2 install-progs
cd "$root"
bin/ffmpeg -L > notices/ffmpeg-license.txt
bin/ffprobe -L > notices/ffprobe-license.txt
