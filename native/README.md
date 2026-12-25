# Local Deckard CLI fixture

Run the two tools as **external processes**. Keep this directory at its original location: the executables reference the local `lib/` by absolute path. There is no system install, npm dependency, static vendoring, or media in the durable project graph.

```sh
cd native
bash fixture.sh
python3 smoke.py
```

On a new Apple Silicon Mac, copy `build.sh`, `fixture.sh`, `smoke.py`, `.gitignore`, `.npmignore` and this README into an otherwise empty `native/` directory. With Apple command-line developer tools and Python 3 installed, first run `bash build.sh` in that directory (a full native compile). Initial setup downloads the source and clip over HTTPS. The scripts check SHA-256 digests, configure out of tree, build with `make -j2 install-progs`, and use no third-party Python packages. Rebuild in a fresh directory rather than reusing an unrelated source or build tree. The `native/` npm ignore excludes the whole directory; Git ignores the generated files; only the scripts, this README and `notices/` are versioned.

## Source, license and boundaries

- [Deckard release `deckard-9.1-p2.4`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2.4) only offered a Windows x64 shared binary plus checksums at inspection. Used the [source archive](https://codeload.github.com/timsoret/deckard-ffmpeg/tar.gz/711a7e0d6e0385b75f21b073873561b4479588c9) at `711a7e0d6e0385b75f21b073873561b4479588c9`, SHA-256 `227e45613ae1ca28697ee5ec7359b1cda0642f7f53b402e2c884c0bea7093710`. This is a local checksum pin, not an upstream signature. The CLI banner alone says 9.1. No source patches or extra codec libraries.
- [Upstream build instructions](https://github.com/timsoret/deckard-ffmpeg/blob/711a7e0d6e0385b75f21b073873561b4479588c9/INSTALL.md) and [Apple Silicon CI](https://github.com/timsoret/deckard-ffmpeg/blob/711a7e0d6e0385b75f21b073873561b4479588c9/.github/workflows/ci.yml) informed the shared build. `build.sh` is the exact component list, extended for editing, PNG, frame hashes and short MP4s. Only file/pipe protocols, no network. No x264, libass or drawtext. Inspect `bin/ffmpeg -filters`, `-encoders` and `-buildconf` before using other components.
- FFmpeg developers and Deckard contributors, LGPL-2.1-or-later. See `notices/{COPYING.LGPLv2.1,LICENSE.md,CREDITS,README.md,DECKARD.md}` and both `*-license.txt` files. `src/` preserves the full corresponding source and its file-specific notices. This local smoke does not distribute a build.
- [Flower, MDN Interactive Examples contributors](https://github.com/mdn/interactive-examples/blob/9991b045e1561681d3ffc66215b92f68531ec97b/live-examples/media/cc0-videos/flower.mp4), [CC0 1.0](https://github.com/mdn/interactive-examples/blob/9991b045e1561681d3ffc66215b92f68531ec97b/LICENSE) (`notices/flower-LICENSE`). The [MDN-hosted file](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4) and `fixture.sh`'s commit-pinned copy have identical SHA-256 `0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451` (1,128,375 bytes). No individual photographer is credited in the source.
- [IMG_2479 squeaking](https://archive.org/details/IMG2479Squeaking), uploaded by "mg" to the Internet Archive under the [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/). `fixture.sh` saves it as `fixtures/phone.mov`, SHA-256 `070c123c4cf0c1a662da96615239700ab3da588c9cc31bc720ddf232b46fd070` (13,270,067 bytes). It is an unedited iPhone recording of nesting birds: 1280×720 H.264 with a -90° display matrix, variable frame rate near 30 fps, mono 44.1 kHz AAC. Flower's audio track is digital silence, so this clip carries the sound tests.

## Inspect and extract

```sh
bin/ffprobe -v error -show_streams -show_format -of json fixtures/input.mp4
mkdir -p smoke
bin/ffmpeg -nostdin -v error -threads 1 -ss 1.501500 -i fixtures/input.mp4 \
  -map 0:v:0 -an -frames:v 1 -c:v png -threads 1 -f image2pipe pipe:1 > smoke/source.png
```

This clip is 960×540, H.264 High yuv420p, CFR 30000/1001, stream time base 1/30000, start PTS 0, 150 pictures **over 5.005 s** (1001 ticks each). AAC stereo at 48 kHz and the container run to 5.055 s; do not infer frame count from container duration. Frame numbers here are zero-based.

`smoke.py` runs fresh ffprobe processes (wall clock including launch, JSON output and exit; no filesystem cache eviction), saves `smoke/input.json`, probes every frame's PTS and key flag, then hashes a full sequential raw YUV decode. Six input-side accurate `-ss` seeks across the keyframes at 0 and 90 must match unique reference hashes. Targets are exact microsecond timestamps, not a general rounding policy.

For the edit it concatenates frames `[96,141)` then `[12,57)` using `split`, `trim`, `setpts`, `concat`, `scale` and `format`. It checks all 90 output frames against slices of a separately scaled sequential decode. It requires identical bytes from two edited PNGs (`smoke/preview.png`) and two software MPEG-4 Part 2 outputs (`smoke/cut.mp4`, `smoke/repeat.mp4`). The playback copy (`smoke/preview.mp4`) uses Apple `h264_videotoolbox`; no bit-exact claim for that encoder. Each video-only MP4 must decode to 90 frames at 640×360 over 3.003 s. This is a same-machine check on one fixture, not parity, a cross-platform determinism guarantee, or a comparison with upstream benchmarks.
