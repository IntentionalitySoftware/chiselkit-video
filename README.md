# ChiselKit Video — local headless prototype

Use `@chiselkit/video` by itself for deterministic timeline editing, JSON checkpoints, exact changes, undo and render planning. The package contains the ESM Kit and declarations; its only runtime dependency is Zod. It does not require Brain, a database, a Worker, native codecs or credentials. The optional source adapter in this checkout attaches the same Kit to real ChiselKit Brain.

## Standalone

From this checkout, run `npm run test:standalone` with Node 24.12+ and the development toolchain installed. It builds just the standalone entry, packs it, and uses a fresh temporary consumer with only Video and Zod installed. It checks the consumer under strict TypeScript with no ambient types, runs it with global module search disabled, verifies Brain and host packages cannot resolve and checks JSON restore, replay, undo, invalid edits and planning. No Brain or native binaries are needed for this test. To use the Kit elsewhere, run `npm pack` here and install the local tarball in the consumer; nothing is published.

```ts
import { empty, kit, planRender, type Asset, type Inputs } from "@chiselkit/video";

function mirror(asset: Asset, inputs: Inputs) {
  const start = kit.apply(empty(), [
    { op: "addAsset", asset },
    { op: "addClip", clip: { id: "take", source: asset.id, track: "v1",
      startMs: 0, inMs: 0, outMs: asset.durationMs } },
  ], inputs);
  if (!start.ok) return start;
  const saved = kit.checkpoint(start.value.state);
  const edit = kit.apply(kit.restore(saved), [
    { op: "setEffect", id: "take", effect: { id: "mirror", kind: "hflip" } },
  ], inputs);
  if (!edit.ok) return edit;
  const { state, changes, previous } = edit.value;
  return { state, changes, previous, render: planRender(state, { mode: "cut" }) };
}
```

`inputs` is `{ clockMs: number, seed: string, timeZone: string }`; current edits use caller-allocated IDs and need no clock or randomness. Checkpoints are normalized JSON copies, not storage handles. Apply `changes` to the same original state to replay, or `previous` to the edited state to undo. `planRender` returns content references and a semantic plan only. The Kit does not create host revisions, keys or receipts. `src/local.ts` is a separate, optional Node-only fixture renderer. The standalone package excludes that bridge, all Brain bindings and binaries.

## Reproduce on an Apple Silicon Mac

For the **optional Brain integration** use Node 24.12+ (verified with 24.24.0), npm, ChiselKit Brain pinned in `brain-pin.json` (revision `baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae`, a clean detached checkout at `../.pins/chiselkit-brain-baf87dc`, created with `git clone https://github.com/IntentionalitySoftware/chiselkit-brain.git ../.pins/chiselkit-brain-baf87dc && git -C ../.pins/chiselkit-brain-baf87dc checkout --detach baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae`) with `jsonBackend`, `node` and `cloudflare` exports, and locally built `native/bin/{ffmpeg,ffprobe}`, `native/lib/` and `native/fixtures/input.mp4`. See [native setup, license and source pins](native/README.md); no native build happens in npm scripts, and this repository contains no FFmpeg/Deckard source, binaries or media. For a fresh source checkout run `npm ci --ignore-scripts --no-audit --no-fund` first. For Brain only, link the pin with `npm install --no-save --offline --ignore-scripts --no-audit --no-fund ../.pins/chiselkit-brain-baf87dc`; the manifest and lockfile stay Brain-free. `test/brain-pin.test.ts` fails if the link resolves anywhere else, the checkout is dirty or not at the pinned revision. `test/surface.test.ts` derives the Workers RPC surface of `VideoService`, `VideoObject` and the default export in local workerd and fails on any name outside the allow-list granted by Brain's `tests/surface.test.ts` at that revision; it also checks that Brain objects are addressed only by name (`getByName`/`idFromName`), never `idFromString`/`newUniqueId`.

The `brain-node` and `brain-cloudflare-do` adapters are the `@chiselkit/brain/node` and `@chiselkit/brain/cloudflare` entry points, respectively. The revision RPC is still `brain.head(ctx)`. See the [ChiselKit Brain repository](https://github.com/IntentionalitySoftware/chiselkit-brain/tree/baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae) at the pinned revision.

```sh
cd chiselkit-video
npm run test:standalone
npm run check
npm test
npm run prove:standalone
npm run prove
npm run prove:workerd
```

`prove:standalone` initializes the same imported Flower timeline in an isolated package consumer and one Brain SQLite document. It uses identical explicit inputs, compares the entire successful domain result (`state`, `changes`, `previous`), the typed overlap rejection and the render spec before host pinning. The Node proof harness passes the isolated consumer’s spec directly to Deckard without a cache. Brain calls a separately injected executor with a fresh empty store. The script compares actual bytes before writing `proof/brain/{standalone.mp4,brain.mp4,parity.json}`. Both cuts measured 212,945 bytes with the SHA-256 below. Brain also independently checks viewer refusal, write retries, history, catch-up and a cold reopen. This test starts **after** import, so its edit is tx 1; the two longer host regressions start empty and import at tx 1, so their edit is tx 2. Both yield the same edited digest.

`prove` writes `node-proof.json`, `before.png`, `edited.png` and `edited.mp4` in the supplied directory (default `proof/brain/`). It closes/reopens SQLite and verifies the recovered project and completed job. `prove:workerd` needs that JSON; it runs the same procedure through a test client → private `VideoService` RPC → `VideoObject` → private render binding → local process. It checks that public fetch returns 404, compares domain results, plans, keys, receipts, executor invocations and uncached render hashes against Node, then writes `workerd-proof.json`. Miniflare 4.20260515.0 launches local workerd 1.20260515.1. The HTTP test harness exists only in the local script; there is no public route. Both proofs use fresh temporary directories and remove them afterward.

`playback` is optional. It verifies the edited MP4's SHA-256 against the workerd proof, transcodes it to `proof/brain/playback.mp4` using Apple H.264 VideoToolbox for browser viewing and counts the decoded frames. Only the software render and PNG are compared byte for byte, not the H.264 derivative.

Where a preserved local baseline exists, `npm run compare:original` also compares both new proofs with the preserved pre-`JobExecutor` baseline in `proof/`, writing `proof/brain/comparison.json`. The command requires those original files, which are not in this repository; it is not part of a clean first run. Generated `proof/` outputs are ignored by Git.

## Opt into Brain for one document

```ts
import { openNodeBrain } from "@chiselkit/brain/node";
import { empty, kit } from "./src/index.ts";
import { video, videoClient, submitPreview } from "./src/brain.ts";
import { localExecutor } from "./src/executor.ts";

const runtime = openNodeBrain({ directory: "./project-db", backend: video, executor: localExecutor("./media-cas") });
const brain = videoClient(runtime);
// Supply fresh authenticated Brain contexts on every call. Check each typed outcome.
// brain.create(ctx(), { state: kit.checkpoint(empty()) })
// brain.apply(ctx(), { requestId: 1, baseTx: "0", edits: [...] })
// submitPreview(brain, ctx(), { at: "1", mode: "cut", requestId: 1 })
// await runtime.close()
```

`src/brain.ts` uses Brain’s `jsonBackend(kit)` to map `changes` to `Written.changes.edits` and retain `previous`. It adds transition, trace, integrity and summary hooks. See `scripts/standalone-proof.ts` and `scripts/exercise.ts` for running examples. Expose the validated Video client/service, not a raw Brain client. `videoClient` checks initial state and re-derives expected jobs from pinned historical reads; a substituted plan with a valid revision fails `PlanMismatch`. Brain handles tenant checks, actor, monotonic tx, request receipts, conflicts, branch/history, job status, revision pin and job keys. `src/render.ts` compiles an allowlisted numeric/enum plan, never CLI text. `src/local.ts` verifies the input hash and manifest, probes video duration, builds scoped argv and filtergraphs locally and calls `execFile` without a shell. It streams the SHA-256 of the host-owned input (default `native/fixtures/input.mp4`, overridable with the `input` option) and keeps a bounded in-memory `ProbeCache` of hash, size and probed metadata keyed by resolved path. Any change to device, inode, size, mtime or ctime invalidates the entry, and a cache hit still checks the requested `inputRefs`. Inputs that change during a probe or render fail. Probing accepts any MOV/MP4 video stream with a positive integer width and height, a valid frame rate and time base, a finite duration and a zero start time. Each native process gets `timeoutMs` (default 300,000 ms); `AbortSignal` cancellation is unchanged. `localExecutor(directory, options)` passes the same options through. `src/executor.ts` handles cancellation and stores verified content by SHA-256 alongside per-job receipts outside SQLite. Only references cross back. The filtergraph in the JSON proof is from a separate native rerender, not persisted in Brain.

Video emits a typed `JobSubmission` with `capabilities: { hardware: "cpu", runtime: "deckard-ffmpeg" }`, `pinnedRevision`, `inputRefs`, kind, version, plan and caller delivery controls. The host injects one `JobExecutor` directly. There is **no placement selection** in the timeline or Brain. `execute(JobRequest)` resolves to a typed result with `artifactRefs` when rendering finishes; `status(key)` reports coarse progress (0.1 active or 1 complete), and `cancel(key)` aborts local work best-effort. Duplicate active requests share a promise and completed requests verify the cached bytes. The private workerd binding forwards these three methods to the same Node executor. The test-only stub in `test/executor.test.ts` verifies the injection boundary; both end-to-end proofs use the real executor.

## Timeline contract

- One asset per lowercase SHA-256 with byte count, MIME, available streams and duration. No paths, bytes, opaque effect arguments or arbitrary filters. Default tracks: `v1`, `a1`, `c1`. Named tracks can be added. A video clip only uses video; add a separate audio clip for sound.
- IDs are caller-allocated; canonical arrays are ordered by ID, effect chains by application order. Integer millisecond endpoints are half-open. Source speed is 0.25–4 with thousandth precision and must yield integral timeline milliseconds. Split points must map exactly to integral source milliseconds. Audio gain is linear 0–8. Bounds, references, duplicate IDs, stream kinds, effects and same-track overlap are checked on the final state of an atomic batch.
- `trim` keeps the timeline start. `split` takes an absolute timeline point and a new right ID. `rippleDelete` closes only the deleted duration on that track. `moveClip` preserves track kind. Adjacent endpoints form cuts; optional dissolve/wipe records join adjacent video clips, and outgoing edges follow a split. `addCaption` uses a caption lane. `setEffect` replaces in place by ID or appends; upscale/frame-generation nodes carry model hashes and typed parameters.
- Each batch returns **one net patch** of changed rows and removed IDs, plus the inverse patch in `previous`. No transient split ID leaks into a net diff. `diffLimit: 0` suppresses that patch in the write response while `changesSince` remains exact. Apply inverse edits with the correct `baseTx`. `trace` maps track/time to source/effects or caption. `describe` bounds UTF-8 JSON bytes, prioritizing counts, lanes and time-ordered clip summaries over full detail.
- See `src/model.ts` for caps: 128 assets, 32 tracks, 512 clips and captions each, 512 transitions, 8 effects per clip, 64 edits per call, 512 KiB graph and 32 KiB description. These are conservative prototype guardrails, not measured memory maxima. Both hosts accepted a 392,120-byte graph with 512 clips and 512 captions, described it in 2,019 of 2,048 bytes and rejected clip 513 with `VideoTooLarge` without advancing tx.

## Measured edit

Input: MDN CC0 Flower `0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451`. Use the **5.005 s video**, not 5.055 s container. Agent tx 2 trims, splits twice, ripple-deletes the middle, mirrors and desaturates the first retained clip. Net change: `flower` now plays source [1001,2002) ms at 0, `ending` plays [3003,5005) ms at 1001. The inverse restores `flower` [0,5005) and removes `ending`. Both hosts returned digest `7e083c67e0d2a080d427345142c0aeb641c3c2151951e28251a486a453f76263`. The proof checks `changesSince`, actor, stale and mismatched requests, A/B fork, inverse, `revertTo` and historical rendering.

| Output | SHA-256 |
|---|---|
| Before PNG | `90dce6d6821f9b679d3eb766756128be3a808eafb008ec7d19b1b471d3334eda` |
| Edited PNG | `2236bf93ba1843bdca0ad45b8c38e0df007160bfab0f1e0990db00efd2bb0f75` |
| Edited MPEG-4 Part 2 MP4 | `daa6e112ba603eff2968883c7bd022a0ca971c7a53ed69fa4862efe9a1275e60` |

Three native executions per host despite retries. All three outputs matched separate fresh encodes bypassing job receipts and the original baseline. Capabilities and revised semantic fields changed the plan hashes and tenant job keys (cut `d6a9697e…` → `5f54efe0…`), not the edit, undo, filtergraphs, executor version or bytes. Native tests compare the first image to an independently selected frame 30 and decode all 90 frames: 30 monochrome followed by 60 color. Output is 480×270, 30000/1001 fps, 3.003 s. Seeded tests also cover 100 split/ripple/undo sequences.

## Boundaries

Only a single contiguous video lane from one host-owned local input, 1× speed, hard cuts and ordered mirror/grayscale effects render. Up to 24 segments, 67 ms minimum each, 30 s total; physical frames are quantized by Deckard to the source cadence. Poster means first output frame. Gaps, layers, mixed sources, audio clips, captions, transitions, GPU/model nodes and retiming fail explicitly rather than being dropped. No cross-machine codec bit-exactness claim, GPU worker, multi-tenant media ACLs, distributed job queue, remote object store, production host configuration, generated release contract or deployment. The local backend trusts the host-owned input and cache directory; the service binding is not a general upload or arbitrary command service.

`video-v1` / `deckard-v1` are local prototype identities. No migration or backward-compatible release is promised; keep this checkout and matching Brain when reopening local journals. No native source, binaries or fixture are embedded in the Worker. Retain all Deckard LGPL-2.1+ notices in `native/notices/`.

## License

ChiselKit Video's own code and documentation are released under the [MIT License](LICENSE), Copyright (c) 2026 Intentionality Software. Deckard/FFmpeg is a separate, unmodified upstream project ([timsoret/deckard-ffmpeg](https://github.com/timsoret/deckard-ffmpeg) at `711a7e0d6e0385b75f21b073873561b4479588c9`) licensed LGPL-2.1-or-later and is used only as an external process; its notices are preserved in `native/notices/` and are not covered by the MIT License. The Flower fixture is CC0 1.0 (`native/notices/flower-LICENSE`) and is downloaded by `native/fixture.sh`, not stored here.
