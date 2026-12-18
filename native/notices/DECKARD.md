# deckard-ffmpeg

Performance-optimized, strictly **LGPL-2.1+** fork of [FFmpeg](https://ffmpeg.org/), maintained for [Deckard Player](https://deckardplayer.com/ffmpeg/) and published openly for the community.

- **Web & Interactive Benchmarks:** https://deckardplayer.com/ffmpeg/
- **Upstream Base:** `release/9.1` (`0cad0744d7`)
- **Active Branch:** `deckard/9.1`
- **Latest Release Tag:** [`deckard-9.1-p2.4`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2.4) (previous: [`deckard-9.1-p2.3`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2.3), [`deckard-9.1-p2.2`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2.2), [`deckard-9.1-p2.1`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2.1), [`deckard-9.1-p2`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p2), [`deckard-9.1-p1`](https://github.com/timsoret/deckard-ffmpeg/releases/tag/deckard-9.1-p1))
- **Clean Diff vs Upstream:** [`compare/release/9.1...deckard/9.1`](https://github.com/timsoret/deckard-ffmpeg/compare/release/9.1...deckard/9.1)
- **Standalone Benchmarks & Parity Suite:** [`bench/README.md`](bench/README.md)

---

## License & Corresponding Source (LGPL v2.1+)

This repository contains the customized FFmpeg source code (`deckard-ffmpeg`, branch `deckard/9.1`) dynamically linked by Deckard Player, configured with `--disable-gpl` and distributed under the **GNU Lesser General Public License, Version 2.1 or later** ([`COPYING.LGPLv2.1`](COPYING.LGPLv2.1)).

- **Upstream Base:** `release/9.1` (`0cad0744d7`)
- **Release Tag:** `deckard-9.1-p2.4`
- **Statically Linked Third-Party Dependencies:**
  - `dav1d` (commit `12da134`, BSD-2-Clause): https://code.videolan.org/videolan/dav1d — built with optional BSD-2-Clause patch [`patches/dav1d/0001-packed-2d-scan-descriptors.patch`](patches/dav1d/0001-packed-2d-scan-descriptors.patch) (applied automatically by `scripts/build_win64_msvc.ps1`)
  - `zlib-ng` (`2.3.3`, zlib License): https://github.com/zlib-ng/zlib-ng
- **Reproducing & Relinking:** Build compatible Windows x64 LGPL DLLs directly from this repository using [`scripts/build_win64_msvc.ps1`](scripts/build_win64_msvc.ps1) (or with the exact `./configure` flags reported by `ffmpeg.exe -buildconf`). Recipients may replace the Deckard Player FFmpeg `.dll` binaries (`avcodec-63.dll`, `avformat-63.dll`, `avutil-61.dll`, `swscale-10.dll`, `swresample-7.dll`, `avfilter-12.dll`) with modified LGPL builds for their own use.

---

## Complete Patch Stack (`release/9.1` -> `deckard-9.1-p2.4`)

All modifications are isolated as clean, atomic, upstreamable commits with zero public ABI breaks, zero GPL code, and runtime CPUID dispatch (zero global `/arch:AVX2`):

### Phase 1 (`deckard-9.1-p1`)
1. **`d637ff34b4` — `build: support --enable-lto (/GL + /LTCG) cleanly under MSVC toolchain`:** Enables whole-program LTCG under MSVC (`cl.exe` / `link.exe`) and adds minimal LGPL dead-code guards, paired with `dav1d` (`12da134`), `zlib-ng` (`2.3.3`), `/Brepro`, `/pathmap`, and runtime CPUID dispatch.
2. **`84b17cd338` — `avcodec/libdav1d: support dynamic skip_frame via OBU header filtering`:** Honors per-seek `AVCodecContext.skip_frame` (`AVDISCARD_NONREF..ALL`) after `libdav1d_init()` by tracking the active `Dav1dSequenceHeader` and parsing OBU uncompressed headers (`refresh_frame_flags`), reducing decoded frames per ~6.8 s long-GOP 4K AV1 exact seek from `164` to `6` while preserving 100% bit-exact reference slots.
3. **`f22117c895` — `avcodec/avformat: slash cold open, find_stream_info, and first-seek Cues latency`:** Adds `FF_CODEC_CAP_SKIP_FRAME_FILL_PARAM` to `h264dec`, skips `first_dts` probe wait on pre-indexed exact-BPS PCM streams, bulk-buffers MP4 index box reads (`stco`/`co64`/`stsc`/`stts`/`ctts`) + 32-bit `stsz` direct byteswap, adds O(1) sorted append in `ff_add_index_entry`, and adds a bounded direct EBML `Cues` scanner in `matroskadec.c`.
4. **`303a126591` — `avcodec/h264dec,dxva2,hwcontext_d3d11va: cut seek flush churn and E_PENDING stalls`:** Preserves `h264dec` context/tables/pools across `avcodec_flush_buffers` when geometry is unchanged, skips unused software MB/ER/refstruct setup under active hwaccel, replaces coarse Win32 `av_usleep(2000)` (~15.6 ms quantum) on `DecoderBeginFrame` `E_PENDING` with a high-resolution waitable timer, and fixes a `device_hwctx->unlock` leak on staging texture failure.
5. **`52bdfa8848` — `avutil/slicethread,avcodec/prores: guided batch dispatch, register AC decode, and AVX2 dual-block 10-bit IDCT`:** Separates hot atomics across 64-byte cache lines with two-phase batched dispatch in `libavutil/slicethread.c`, adds runtime-dispatched `ff_prores_idct_put2_10_avx2` processing two 8x8 10-bit blocks across 256-bit YMM registers, replaces per-block clear loops with `memset`, and caches AC bitstream state in local registers.

### Phase 2 (`deckard-9.1-p2` -> `deckard-9.1-p2.4`)
6. **`f9b7490dfe` — `avutil/buffer,hwcontext: use FIFO rotation for hardware frame pools`:** Rotates hardware buffer pool allocations in FIFO order instead of LIFO, preventing GPU fence stalls from immediately recycling the most recently submitted D3D11VA surface.
7. **`a952cb8454` — `avformat/mov: eliminate per-sample reallocs, trace calls, and double-buffering in index build`:** Pre-sizes `st->index_entries` and eliminates per-sample heap reallocations, redundant temporary copy buffers, and per-entry trace overhead when opening large MP4/MOV containers (181k+ samples).
8. **`37f46e0693` — `avformat/avio,utils: reuse pooled buffers for large heap-backed packet reads`:** Adds a lightweight reusable buffer pool for large heap-backed packet allocations (such as multi-megabyte 8K ProRes frames), cutting `VirtualAlloc`/page-fault churn during high-bitrate sequential decode and scrubbing.
9. **`0715a74f69` — `avcodec/prores: dual-block 12-bit AVX2 IDCT, fused AC LUTs, and BMI2 dual-stream AC decoder`:** Adds runtime-dispatched `ff_prores_idct_put2_12_avx2` for 12-bit ProRes 4444/4444 XQ, replaces branchy Rice/Exp-Golomb tables with fused AC LUTs, and introduces a runtime-dispatched BMI2 dual-stream AC entropy decoder (`proresdec.c`).
10. **`47f6338d59` — `avcodec/libdav1d: avoid triggering dav1d drain on skipped packets and preserve TU metadata`:** Fixes an interaction where skipping a non-reference packet still invoked `dav1d_get_picture()` without feeding new data, triggering `dav1d`'s internal drain on every skipped frame, and preserves temporal-unit metadata across skipped packets.
11. **`2464f2209a` — `patches/dav1d: precompute packed 16-bit 2D coefficient scan descriptors`:** Adds a clean BSD-2-Clause patch for `dav1d` that packs 2D transform coefficient scan coordinates into compact 16-bit lookup descriptors for faster entropy decoding.
12. **`16040e01ca` — `swscale/x86: fix AVX2 nv12cX dither/overrun and add AVX2 10-bit RGB/P010LE kernels`:** Fixes an upstream FFmpeg 9.1 bug in `ff_yuv2nv{12,21}cX_avx2` (interleaved UV dither mismatch under `SWS_BITEXACT` and up to 14-byte row overrun on non-mod-8 chroma widths) and adds runtime-dispatched AVX2 10/12-bit `yuv2rgb` (full-chroma & half-chroma) and `P010LE` conversion kernels.
13. **`e91531d5e4` — `avcodec/dxva2,avformat/utils: adaptive E_PENDING backoff and lazy packet pool arming`:** Yields via `SwitchToThread()` on the first 4 D3D11VA `E_PENDING` retries before stepping up to 150 us and 500 us high-resolution timers (eliminating 500 us timer oversleep when NVDEC is microseconds from completing), and defers `AVBufferPool` creation in `append_packet_chunked()` until the 2nd large packet so 1-packet open/probe calls pay zero pool setup overhead.
14. **`c4dba9375d` — `swscale/x86: 16-wide full-YMM AVX2 yuv2nv{12,21}cX with zero lane crossings`:** Upgrades `ff_yuv2nv{12,21}cX_avx2` to 16-wide full-YMM loads (32 interleaved UV bytes per iteration) with paired-lane dither broadcast, in-lane `pmaddwd` odd-tap handling, and exact `packssdw`+`packuswb` `[0..255]` saturation — beating stock FFmpeg 9.1 while remaining 100% bit-exact and OOB-free.
15. **`c1a3df193e` — `bench: synchronize D3D11VA target frame to eliminate async GPU queue aliasing`:** Synchronizes the reached target `AV_PIX_FMT_D3D11` frame via a 16x16 staging readback (with `--no-gpu-sync` opt-out) so D3D11VA seek/scrub metrics reflect true display-ready hardware completion rather than async CPU submission queue depth.
16. **`5b04f9dc1d` — `swscale/x86: add AVX2 10/12-bit hscale, 2:1 bilinear streaming fast path, and yuv2planeX_8`:** Adds gather-free AVX2 `ff_hscale{10,12}to15_{4,8}_avx2` for 10/12-bit horizontal scaling, a per-tap-verified contiguous 2:1 `[1,3,3,1]/8` streaming bilinear downscaler (`ff_hscale10to15_4_half_avx2`), and 16-wide full-YMM `ff_yuv2planeX_8_avx2` with exact byte-safe tails for semi-planar `NV12`/`NV21` and `SWS_BITEXACT` 8-bit luma output — dropping `4K_420p10 -> 1080p_NV12` to `2.93 ms` (`1.72x` faster than both FFmpeg 8.1 and 9.1) while boosting 10/12-bit bicubic RGB/P010LE paths by an additional `15-25%`.
17. **`096819f2d8` — `bench,scripts: guard pre-flush stale frames, expand 40-case swscale parity, and harden PGO relink key`:** Rejects pre-flush ghost frames in `bench_ffmpeg.cpp` (reporting `stale_dropped=N`, catching upstream FFmpeg 8.1's un-flushed HEVC output FIFO bug fixed in `2df6dab386`), expands `bench_swscale.cpp` to 40 strict parity cases including full 4K -> 1080p NV12, and hashes PGO mode, `-NoPgoAggressive`, linker flags, and `.pgd` files in `scripts/build_win64_msvc.ps1`.
18. **`9b8b05a89b` — `swscale/x86: fused pure-AVX2 half-chroma RGB32 kernel (16 px/iter)`:** Replaces the 2-pass stack-buffered vertical filter + scalar LUT loop in `yuv2rgbx32_X_avx2()` with a fused 16-pixel/iter pure-AVX2 kernel (`ff_yuv2{bgrx,rgbx,xbgr,xrgb}32_half_X_avx2`) using 256-bit vertical luma loads and exact algebraic integer arithmetic mirroring `y_table32[]` bit-for-bit (`0` diffs vs C and non-AVX2 across all 4 RGB32 formats) — dropping `4K_420p10 -> 1080p_BGRA` (half-chroma bicubic) to **`6.36 ms`** (`157.1 fps`, **`1.20x`** faster than official BtbN GCC 16.2.0 MMXEXT `7.61 ms` and **`2.43x`** faster than Stock MSVC `15.46 ms`), completing a 9/9 `libswscale` sweep over official BtbN GCC 16.2.0.

### Build & Profile-Guided Optimization (`scripts/build_win64_msvc.ps1`)
- Per-DLL `/GENPROFILE:PGD=...` -> multi-workload training -> `/USEPROFILE:PGD=...,AGGRESSIVE`.
- Using `,AGGRESSIVE` is critical for large multi-codec DLLs like `avcodec-63.dll`: under default `/USEPROFILE`, MSVC's speed budget compiled only 0.73% of `avcodec` functions for speed and downgraded the rest to `/Os`. `,AGGRESSIVE` expands speed optimization across ~49% of `avcodec` functions, eliminating regressions while still shrinking the 6-DLL footprint by `-8.0%` vs stock FFmpeg 9.1.

---

## Verified Phase 2.2 Benchmarks (3-Way Interleaved 5-Run Medians, Windows x64 — Zero Regressions)

Hardware: **Intel Core i7-7800X (6C/12T @ 3.5 GHz), NVIDIA GTX 1070 (D3D11VA, locked P0 boost), Windows 11 x64**.  
Baselines: **Official LGPL FFmpeg 8.1** (`avcodec-62`) and **Stock MSVC `-O2` FFmpeg `release/9.1` (`0cad0744d7`) + `dav1d 1.5.5` + `zlib 1.3.1`**.

### Cinema Playback, Cold Open, Scrubbing, AV1 & ProRes

| Clip Profile | Metric | FFmpeg 8.1 | FFmpeg 9.1 | `deckard-9.1-p2.2` (PGO) | Improvement (vs 9.1 / vs 8.1) |
|---|---|---:|---:|---:|---:|
| 4K H.264 MP4 (199 MB, D3D11VA) | `OPEN+FSI` / `KF` / `EXACT` / `BACK` | `103.55` / `18.08` / `43.06` / `76.21 ms` | `105.78` / `17.02` / `42.62` / `75.59 ms` | **`3.16`** / **`14.30`** / **`39.19`** / **`71.42 ms`** | **`33.5x`** / **`32.8x`** Open |
| 60.8 GB 4K HEVC 10-bit HDR MKV (D3D11VA) | `OPEN+FSI` / `KF` / `BACK` / `SEQ` | `12.51` / `13.54` / `73.82* ms` / `168.3 fps` | `8.95` / `12.97` / `73.71 ms` / `167.8 fps` | **`4.88`** / **`12.92`** / **`73.65 ms`** / **`167.8 fps`** | **`1.83x`** / **`2.56x`** Open |
| 26.4 GB 2K H.264 MP4 (181k index entries) | `OPEN+FSI` / `KF` / `EXACT` / `BACK` | `67.10` / `4.83` / `21.08` / `28.06 ms` | `51.09` / `4.39` / `18.96` / `32.44 ms` | **`18.86`** / **`2.99`** / **`15.63`** / **`21.52 ms`** | **`2.71x`** / **`3.56x`** Open |
| 13.9 GB 1080p H.264 MKV (D3D11VA) | `OPEN+FSI` / `KF` / `EXACT` / `SEQ` | `33.42` / `5.28` / `15.56 ms` / `631.7 fps` | `24.99` / `5.10` / `16.54 ms` / `600.8 fps` | **`2.67`** / **`2.47`** / **`8.21 ms`** / **`634.3 fps`** | **`9.36x`** / **`12.5x`** Open |
| 10.3 GB 4K H.264 Long-GOP MKV (~6.7 s GOP) | `OPEN+FSI` / `KF` / `EXACT` / `BACK` | `9.07` / `7.69` / `512.96` / `197.10 ms` | `8.91` / `6.74` / `517.26` / `192.65 ms` | **`0.97`** / **`5.17`** / **`511.86`** / **`186.25 ms`** | **`9.19x`** / **`9.35x`** Open |
| 15.5 GB 4K 10-bit AV1 HDR MKV (~6.8 s GOP, SW) | `EXACT_SEEK` / `BACK_SCRUB` / `SEQ` | `1247.9` / `1116.6 ms` / `61.9 fps` | `2310.5` / `953.1 ms` / `70.5 fps` | **`577.5`** / **`471.8 ms`** / **`75.8 fps`** | **`4.00x`** / **`2.16x`** Exact |
| 1080p ProRes 422 HQ MOV (4.1 GB) | `SEQ` / `KF` / `EXACT` / `BACK` | `1315.97 fps` / `2.16` / `4.53` / `2.20 ms` | `1378.26 fps` / `2.04` / `3.77` / `2.04 ms` | **`1834.99 fps`** / **`1.32`** / **`2.65`** / **`1.21 ms`** | **`+33.1%`** / **`+39.4%`** |
| 4K ProRes 422 HQ MOV (3840x2160) | `SEQ` / `KF` / `EXACT` / `BACK` | `245.52 fps` / `3.80` / `7.26` / `3.84 ms` | `246.11 fps` / `4.37` / `7.65` / `3.86 ms` | **`376.74 fps`** / **`2.62`** / **`4.75`** / **`2.51 ms`** | **`+53.1%`** / **`+53.4%`** |
| 8K ProRes 422 HQ MOV (7680x4320) | `SEQ` / `KF` / `EXACT` / `BACK` | `56.13 fps` / `16.14` / `33.58` / `17.45 ms` | `59.03 fps` / `17.16` / `33.44` / `18.72 ms` | **`105.32 fps`** / **`9.57`** / **`20.71`** / **`10.06 ms`** | **`+78.4%`** / **`+87.6%`** |
| 8K ProRes 4444 12-bit MOV (7680x4320) | `SEQ` / `KF` / `EXACT` / `BACK` | `24.63 fps` / `44.57` / `50.05` / `43.42 ms` | `36.32 fps` / `24.14` / `25.26` / `23.84 ms` | **`60.03 fps`** / **`17.18`** / **`17.91`** / **`18.81 ms`** | **`+65.3%`** / **`+143.7%`** |

### 4K 10/12-bit `libswscale` Single-Threaded Benchmarks (9/9 Faster vs Both 8.1 & 9.1)

| Conversion Path (`bench_swscale.exe`) | FFmpeg 8.1 | FFmpeg 9.1 | `deckard-9.1-p2.2` | Speedup (vs 9.1 / vs 8.1) |
|---|---:|---:|---:|---:|
| `1080p YUV420P10LE -> 4K BGRA` (full-chroma bilinear, `_full_2`) | `54.25 ms` | `52.23 ms` | **`10.06 ms`** (`99.4 fps`) | **`5.19x`** / **`5.39x`** |
| `4K YUV420P10LE -> 4K BGRA` (full-chroma bilinear, `_full_1`) | `54.29 ms` | `54.36 ms` | **`13.33 ms`** (`75.0 fps`) | **`4.08x`** / **`4.07x`** |
| `4K YUV420P10LE -> 1080p BGRA` (full-chroma bicubic, `_full_X`) | `26.39 ms` | `26.27 ms` | **`6.81 ms`** (`146.8 fps`) | **`3.86x`** / **`3.87x`** |
| `4K YUV444P12LE -> 1080p BGRA` (full-chroma bicubic, `_full_X`) | `39.63 ms` | `39.09 ms` | **`11.21 ms`** (`89.2 fps`) | **`3.49x`** / **`3.54x`** |
| `4K YUV420P10LE -> 1080p BGRA` (full-chroma Lanczos, `_full_X`) | `32.44 ms` | `33.18 ms` | **`9.58 ms`** (`104.4 fps`) | **`3.46x`** / **`3.39x`** |
| `4K YUV422P10LE -> 1080p P010LE` (bicubic) | `26.86 ms` | `26.59 ms` | **`7.85 ms`** (`127.4 fps`) | **`3.39x`** / **`3.42x`** |
| `4K YUV420P10LE -> 4K P010LE` (unscaled) | `7.78 ms` | `7.83 ms` | **`3.26 ms`** (`306.7 fps`) | **`2.40x`** / **`2.39x`** |
| `4K YUV420P10LE -> 1080p BGRA` (half-chroma bicubic, `yuv2rgbx32_half_X`) | `15.52 ms` | `15.46 ms` | **`6.36 ms`** (`157.1 fps`) | **`2.43x`** / **`2.44x`** (`1.20x` vs BtbN GCC `7.61 ms`) |
| `4K YUV420P10LE -> 1080p NV12` (bilinear, full AVX2) | `5.05 ms` *(corrupt + OOB)* | `5.05 ms` *(corrupt + OOB)* | **`2.93 ms`** (`341.3 fps`, `0` diffs, `0` OOB) | **`1.72x`** / **`1.72x`** + Fixed |

### Binary Footprint, Parity & PE Hardening

- **Total 6-DLL Footprint (`avcodec`, `avformat`, `avutil`, `swscale`, `swresample`, `avfilter`):** **`10.62 MiB` (`11,133,952 B`)** PGO-AGGRESSIVE (`11.68 MiB` Release no-PGO) vs Stock MSVC FFmpeg 9.1 `11.54 MiB` (`12,102,144 B`) — **`-8.0%` (`-0.92 MiB`)**, even with 25+ new AVX2/BMI2 kernels and legacy Flash Video decoders included.
- **Bit-Exact Parity & `checkasm`:** **`8,553 / 8,553`** upstream FFmpeg `checkasm` tests passing (`yuv2yuvX_8_4_0_512_accurate_avx2 = 329.7 cyc` [`18.02x` vs C / `1.70x` vs upstream AVX], `yuv2nv12cX_4_512 = 1,028.1 cyc` [`15.49x` vs C], `prores_idct_put_12_avx2 = 223.4 cyc` [`7.50x` vs C]), `10/10` 3-way/4-way decoded frame FNV-64 hashes matching across FFmpeg 8.1, BtbN GCC 9.1, Stock MSVC 9.1, and `deckard-ffmpeg`, `5/5` end-to-end 4K `ffmpeg` scale SHA-256 pipelines (`-cpuflags 0` pure C vs full AVX2, including half-chroma BGRA), and `40/40` `libswscale` parity + canary overrun checks (vs `29/40` on official BtbN GCC 9.1 which has `290,059` UV pixel diffs on 4K -> 1080p NV12 and up to `151` OOB bytes).
- **Security & Reproducibility:** `0` local path or `.pdb` leaks (vs `228` in stock MSVC builds), `/DYNAMICBASE`, `/HIGHENTROPYVA`, `/NXCOMPAT`, `/Brepro=True`, zero `pgort140.dll` runtime dependency across all 10 emitted binaries.

---

## Reproducing the Windows x64 LGPL Build

Prerequisites: Visual Studio 2022 (MSVC x64 C/C++ tools + CMake + Ninja), Git Bash (`bash.exe`), Python 3 + `meson`, `nasm`, and GNU `make`.

```powershell
# Standard LTO Release build (fetches pinned dav1d 12da134 + applies patches/dav1d + zlib-ng 2.3.3 automatically)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build_win64_msvc.ps1 -Jobs 6

# Optional 2-step Profile-Guided Optimization (PGO-AGGRESSIVE enabled by default on PgoUse; pass -NoPgoAggressive for size-biased PGO)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build_win64_msvc.ps1 -PgoMode PgoGen -OutSubdir pgo-gen -Jobs 6
# ... run representative decoding/probing/scaling workloads using out\pgo-gen\bin\ffmpeg.exe, ffprobe.exe, and bench_ffmpeg.exe,
#     then merge *.pgc via pgomgr /merge into C:\b\ff\pgd\<dll>.pgd ...
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build_win64_msvc.ps1 -PgoMode PgoUse -Jobs 6
```

### Tracking Upstream FFmpeg Releases

Every upstream FFmpeg release branch gets a matching `deckard/<version>` branch (`deckard/9.1`, `deckard/9.2`, `deckard/10.0`, ...):

```bash
git remote add upstream https://github.com/FFmpeg/FFmpeg.git
git fetch upstream
git checkout deckard/9.1
git merge upstream/release/9.1
```
