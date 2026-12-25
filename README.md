# ChiselKit Video

**A headless timeline editor an AI agent can drive, diff, undo and hand to a renderer, without ever writing an FFmpeg command line.**

Ask an agent to *"drop the first second, cut the dead middle, and make the opening shot mirrored black-and-white."* The usual answer is a hand-assembled `ffmpeg -filter_complex …` string. That works until the next message, *"actually, put the middle back,"* because there is no record of what changed, no undo, and no way to check the edit before spending CPU on a render.

ChiselKit Video treats the edit as data. A timeline is a small JSON document of media assets (identified by SHA-256), tracks and clips. You or your agent send intent-level edits such as `trim`, `split`, `rippleDelete` and `setEffect`, and get back three things:

- **the new timeline**, validated as a whole, so a bad batch never half-applies;
- **the exact net change and its inverse**, so you can replay, review or undo the edit;
- **a render plan** on request: typed, allow-listed segments that name content hashes, never file paths or command-line text.

> **Status: local, headless prototype.** `@chiselkit/video` is not published to npm; you build and pack it from this checkout. The standalone Kit *plans* renders but never renders anything itself, and its only runtime dependency is [Zod](https://zod.dev). Rendering in this repository is done by a separately built, unmodified [Deckard](https://github.com/timsoret/deckard-ffmpeg) CLI running as an external local process. Durable history comes from the optional [ChiselKit Brain](https://github.com/IntentionalitySoftware/chiselkit-brain) runtime, which is a different thing from the Deckard CLI. You need neither to edit.

## A real edit, start to finish

The source is MDN's CC0 *Flower* clip: 5.005 seconds of video, 960×540 at 30000/1001 fps. One batch trims the first second, splits out the middle second and ripple-deletes it, then mirrors and desaturates the opening shot.

```ts
import { empty, kit, planRender, trace, type Asset } from "@chiselkit/video";

const inputs = { clockMs: 0, seed: "demo", timeZone: "UTC" };
const flower: Asset = {
  id: "0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451",
  size: 1128375, mediaType: "video/mp4", durationMs: 5005, streams: ["audio", "video"],
  display: { width: 960, height: 540 },
};

const imported = kit.apply(empty(), [
  { op: "addAsset", asset: flower },
  { op: "addClip", clip: { id: "flower", track: "v1", source: flower.id, startMs: 0, inMs: 0, outMs: 5005 } },
], inputs);
if (!imported.ok) throw new Error(imported.message);
const before = imported.value.state;

const edit = kit.apply(before, [
  { op: "trim", id: "flower", inMs: 1001, outMs: 5005 },
  { op: "split", id: "flower", atMs: 1001, rightId: "discard" },
  { op: "split", id: "discard", atMs: 2002, rightId: "ending" },
  { op: "rippleDelete", id: "discard" },
  { op: "setEffect", id: "flower", effect: { id: "mirror", kind: "hflip" } },
  { op: "setEffect", id: "flower", effect: { id: "mono", kind: "grayscale" } },
], inputs);
if (!edit.ok) throw new Error(edit.message);
const { state, changes, previous } = edit.value;

const undo = kit.apply(state, previous, inputs);
const saved = JSON.stringify(kit.checkpoint(state));

console.dir({
  clips: state.clips.map(c => `${c.id}: source [${c.inMs}, ${c.outMs}) at ${c.startMs} ms`),
  changes, previous,
  undoRestoresOriginal: undo.ok && JSON.stringify(undo.value.state) === JSON.stringify(before),
  checkpointRoundTrips: JSON.stringify(kit.restore(JSON.parse(saved))) === JSON.stringify(state),
  at1500ms: trace(state, { track: "v1", atMs: 1500 }),
  overlap: kit.apply(state, [{ op: "moveClip", id: "ending", startMs: 999 }], inputs),
  render: planRender(state, { mode: "cut" }),
}, { depth: null });
```

Here is what that gives you.

**The timeline.** `flower` now plays source `[1001, 2002)` ms at the start of the timeline, mirrored and then grayscale. A new clip, `ending`, plays source `[3003, 5005)` ms immediately after it at 1001 ms. Times are integer milliseconds and every range is half-open. The temporary `discard` clip never appears in the result.

**The change and its inverse.** `changes` is one net patch that puts the two clips and removes nothing. Apply it to the original timeline to replay the edit anywhere: another process, a test, a code review. `previous` is the inverse patch: it removes `ending` and restores `flower` to `[0, 5005)` with no effects. Applying it to the edited timeline gives back the original exactly (`undoRestoresOriginal: true`). `kit.checkpoint` returns a normalized plain-JSON copy you can store anywhere and `kit.restore` reads it back.

**Answers about the timeline.** `trace` maps a timeline position to its source. At 1500 ms you are in `ending`, at source 3502 ms, with no effects.

**Typed refusals.** Mistakes come back as values, not exceptions or partial state. Moving `ending` to 999 ms would overlap `flower`, so the whole batch is rejected:

```json
{ "ok": false, "code": "InvalidEdit", "message": "Overlap: ending" }
```

**The render plan.** `planRender` compiles the timeline into a semantic plan plus content references, ready for a host to hand to an executor:

```json
{
  "kind": "preview",
  "capabilities": { "hardware": "cpu", "runtime": "deckard-ffmpeg" },
  "version": "deckard-v2",
  "plan": {
    "mode": "cut",
    "version": "deckard-v2",
    "canvas": { "width": 480, "height": 270 },
    "segments": [
      { "source": "0cd83d94…78924451", "inMs": 1001, "outMs": 2002, "audio": true, "filters": ["hflip", "grayscale"] },
      { "source": "0cd83d94…78924451", "inMs": 3003, "outMs": 5005, "audio": true, "filters": [] }
    ]
  },
  "inputRefs": [{ "sha256": "0cd83d94…78924451", "size": 1128375, "mediaType": "video/mp4" }]
}
```

(Hashes are shortened here; the real output carries all 64 hex digits.) The plan is not a command line. Turning it into argv and a filtergraph happens later, on the host, in [`src/local.ts`](src/local.ts). Anything the preview renderer cannot do comes back as `UnsupportedRender` rather than being silently dropped. Add a caption to this timeline and `planRender` returns `{ ok: false, code: "UnsupportedRender", message: "Deckard preview does not support captions" }`.

`inputs` is `{ clockMs, seed, timeZone }`. Current edits need no clock or randomness because IDs are allocated by the caller, but the Kit takes them explicitly so it never reads a host clock or RNG.

## Cut two phone clips together

A phone usually stores a portrait video sideways plus a "rotate me" flag, and two clips rarely agree on shape, frame rate or sound. This joins two files and writes a preview you can watch. It runs from this checkout, with the Deckard tools built (see [below](#optional-render-locally-with-deckard)).

```ts
import { writeFile } from "node:fs/promises";
import { empty, kit, planRender } from "./src/index.ts";
import { probeInput, render } from "./src/local.ts";

const files = ["first.mov", "second.mov"];
const [a, b] = await Promise.all(files.map(async input => (await probeInput({ input })).asset));

const edit = kit.apply(empty(), [
  { op: "addAsset", asset: a! }, { op: "addAsset", asset: b! },
  { op: "addClip", clip: { id: "one", track: "v1", source: a!.id, inMs: 1010, outMs: 3510, startMs: 0 } },
  { op: "addClip", clip: { id: "two", track: "v1", source: b!.id, inMs: 2000, outMs: 4777, startMs: 2500 } },
], { clockMs: 0, seed: "", timeZone: "UTC" });
if (!edit.ok) throw new Error(edit.message);

const spec = planRender(edit.value.state, { mode: "cut" });
if (!spec.ok) throw new Error(spec.message);
const preview = await render(spec.value.plan, undefined, spec.value.inputRefs, { inputs: files });
await writeFile("preview.mp4", preview.data);
```

- **Shape.** The first clip decides the canvas: its upright shape, with the long side at 480 pixels. A 9:16 phone clip gives 270×480. Clips of another shape are scaled to fit and get black bars, never stretched. `probeInput` records each file's upright size as the asset's optional `display`; if the first clip's asset has none, the canvas is 480×270 and the picture still keeps its shape.
- **Sound.** Each video clip brings its own sound, so trims, splits and ripple deletes cannot pull the two apart. A file without sound plays as silence between the others. If no clip has sound, the preview has no audio stream.
- **Timing.** Picture and sound are each cut against the timeline clock. Sound is exact to the sample. Picture lands on a 30000/1001 fps grid, so it can sit about one source frame off, and that offset does not add up over many cuts. Frames outside a trim never appear.
- **Files.** The plan names files by SHA-256 only. The host passes paths in `inputs`, in any order, and the runner matches them by content. A missing or edited file fails the render.

## Try it

You need Node 24.12 or newer and npm.

```sh
git clone https://github.com/IntentionalitySoftware/chiselkit-video.git
cd chiselkit-video
npm ci --ignore-scripts --no-audit --no-fund
npm run test:standalone
```

`test:standalone` builds only the standalone entry, packs it, and installs it into a fresh temporary consumer that contains nothing but Video and Zod. It type-checks that consumer under strict TypeScript with no ambient types, runs it with global module search disabled, confirms Brain and host packages cannot be resolved, and checks JSON restore, replay, undo, a rejected edit and render planning. It needs no Brain, native binaries, database, Worker or credentials.

To run the example above yourself, pack the Kit and install the tarball into a scratch project next to the checkout:

```sh
npm pack
mkdir ../video-try && cd ../video-try
npm init -y
npm install ../chiselkit-video/chiselkit-video-0.1.0.tgz
```

Save the example as `edit.mts` in `video-try`, then run `node edit.mts`. `npm pack` builds `dist/` first; the tarball holds only the ESM Kit, its type declarations, `package.json`, the README and the license.

## How the pieces fit

```mermaid
flowchart LR
  A[Agent or app] -- semantic edits --> K["Video Kit<br/>kit.apply"]
  K -- "state, changes, previous" --> A
  K -- planRender --> P["Render spec<br/>plan + content refs"]
  B["ChiselKit Brain<br/>(optional)"] -. "journal, history,<br/>pinned jobs" .-> K
  P --> H[Host JobExecutor]
  H -- "separate process" --> D["Deckard CLI<br/>(external, LGPL)"]
  D -- "bytes stored by SHA-256" --> H
```

The Kit owns the timeline and the plan. The host owns media, compute and where a job runs. Brain, when you add it, owns durable history. Media bytes never enter the timeline or Brain; only content-addressed references cross those boundaries.

## Optional: durable history with ChiselKit Brain

[`src/brain.ts`](src/brain.ts) attaches the same Kit to [ChiselKit Brain](https://github.com/IntentionalitySoftware/chiselkit-brain/tree/baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae) through Brain's `jsonBackend(kit)`. Brain then supplies what a single in-memory edit cannot: tenant checks, actors, a monotonic `tx`, request receipts for retries, optimistic-concurrency conflicts, history and branching, `changesSince` catch-up, and render jobs pinned to an exact revision.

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

Expose the validated `videoClient`, not a raw Brain client. It checks the initial state and re-derives the expected job from a pinned historical read, so a substituted plan with a valid revision fails with `PlanMismatch`. The revision RPC is still `brain.head(ctx)`. [`scripts/exercise.ts`](scripts/exercise.ts) and [`scripts/standalone-proof.ts`](scripts/standalone-proof.ts) are complete running examples.

Video emits a typed `JobSubmission` with `capabilities: { hardware: "cpu", runtime: "deckard-ffmpeg" }`, `pinnedRevision`, `inputRefs`, kind, version, plan and caller delivery controls. The host injects one `JobExecutor` with `execute`, `status` and `cancel`; there is no placement logic in the timeline or in Brain. [`src/executor.ts`](src/executor.ts) is the local executor: it shares duplicate active requests, verifies cached bytes, cancels best-effort and stores output by SHA-256 with per-job receipts outside SQLite. Only references come back.

Brain is pinned in [`brain-pin.json`](brain-pin.json) at revision `baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae` and linked from a clean detached checkout beside this one. The manifest and lockfile stay Brain-free:

```sh
git clone https://github.com/IntentionalitySoftware/chiselkit-brain.git ../.pins/chiselkit-brain-baf87dc
git -C ../.pins/chiselkit-brain-baf87dc checkout --detach baf87dc7f03f4ad0384c5f0c0fc371d75cf208ae
npm install --no-save --offline --ignore-scripts --no-audit --no-fund ../.pins/chiselkit-brain-baf87dc
```

[`test/brain-pin.test.ts`](test/brain-pin.test.ts) fails if the link resolves anywhere else, or if that checkout is dirty or at another revision. Brain's `brain-node` and `brain-cloudflare-do` adapters are its `@chiselkit/brain/node` and `@chiselkit/brain/cloudflare` entry points. [`worker/index.ts`](worker/index.ts) hosts the same backend in local workerd behind a private `VideoService` RPC. [`test/surface.test.ts`](test/surface.test.ts) derives the Workers RPC surface of `VideoService`, `VideoObject` and the default export, fails on any name outside the allow-list granted by Brain's `tests/surface.test.ts` at that revision, and checks that Brain objects are addressed only by name (`getByName`/`idFromName`), never `idFromString`/`newUniqueId`.

## Optional: render locally with Deckard

Rendering uses [timsoret/deckard-ffmpeg](https://github.com/timsoret/deckard-ffmpeg), unmodified and run only as a separate process. This repository contains no FFmpeg or Deckard source, binaries or media, and no npm script compiles anything native. [`native/README.md`](native/README.md) explains how to build `native/bin/{ffmpeg,ffprobe}` and `native/lib/` on an Apple Silicon Mac, how to download the two test clips to `native/fixtures/`, and the source pins, checksums and licenses involved.

[`src/local.ts`](src/local.ts) is the Node-only bridge. It is not part of the packaged Kit. It streams and verifies the SHA-256 of each host-owned file (`inputs` for several, `input` for one, default `native/fixtures/input.mp4`), probes it, matches it to the plan by hash, builds scoped argv and filtergraphs from the allow-listed plan, and calls `execFile` without a shell. Hashes and probe results are cached in memory, keyed by resolved path; any change to device, inode, size, mtime or ctime invalidates the entry, and inputs that change during a probe or render fail. A render fails if FFmpeg writes fewer frames than the timeline needs. Each native process gets `timeoutMs` (default 300,000 ms) and honors `AbortSignal` cancellation.

With Brain linked and the native tools built, the full suite and proofs run from the checkout:

```sh
npm run check
npm test
npm run prove:standalone
npm run prove
npm run prove:workerd
```

- `prove:standalone` runs the same Flower edit in the isolated package consumer and in one Brain SQLite document with identical inputs, compares the full domain result, the typed overlap rejection and the render spec, renders both and requires identical bytes.
- `prove` runs the edit and a two-file phone cut through Brain on Node, renders, closes and reopens SQLite, verifies the recovered project and completed job, and writes `node-proof.json`, `before.png`, `edited.png`, `edited.mp4` and `phones.mp4` to the given directory (default `proof/brain/`).
- `prove:workerd` needs that JSON. It repeats the procedure through a test client, the private `VideoService` RPC, `VideoObject` and a private render binding in local workerd (Miniflare 4.20260515.0), checks that public fetch returns 404, and compares results, plans, keys, receipts, executor calls and uncached render hashes against Node.
- `npm run playback` is optional and Mac-only: it transcodes the verified MP4 with Apple VideoToolbox H.264 for browser viewing. Only the software render and PNGs are compared byte for byte.

The proofs use fresh temporary directories and remove them afterward. Generated `proof/` output is ignored by Git.

## What has been measured

The edit above, run through Brain on both Node and local workerd, produced the edited timeline digest `de974fb27b58e0398b9fc7525709edb378d91f288f347f69f14cbc197cacb8cc` on both hosts. The proofs also check `changesSince`, actors, stale and mismatched requests, an A/B fork, the inverse, `revertTo` and rendering from history. Retries did not cause extra native runs: each host made four native executions, one of them the two-file cut.

On Linux x86_64 with Deckard built from the pinned source, the rendered outputs were:

| Output | SHA-256 |
|---|---|
| Before PNG | `90dce6d6821f9b679d3eb766756128be3a808eafb008ec7d19b1b471d3334eda` |
| Edited PNG | `2236bf93ba1843bdca0ad45b8c38e0df007160bfab0f1e0990db00efd2bb0f75` |
| Edited MPEG-4 Part 2 MP4 | `e6e92039f441ea9718fe1e65cc1571615ca431d07e0c86220b83165806400d94` |

The edited MP4 is 480×270 at 30000/1001 fps and 3.003 s long. All 90 frames decode: 30 monochrome, then 60 in color. These hashes repeat on the same machine and binary. The two PNGs also match earlier Apple Silicon output. The MP4 is not a cross-platform claim: earlier versions already differed between Mac and x86, and this version has not been rendered on a Mac. Seeded tests also cover 100 random split, ripple and undo sequences.

[`test/phone.test.ts`](test/phone.test.ts) cuts a real portrait iPhone recording against Flower and compares the result with the source files: picture shape, black bars, which frame plays when, and where the sound falls on both sides of each cut. A second test makes 24 cuts at awkward times and checks that the sound has not drifted. Flower's own audio track is digital silence, so the iPhone clip carries the sound checks.

## Timeline rules

- **Assets.** One per lowercase SHA-256, with byte count, MIME type, available streams, duration and an optional upright `display` size. No paths, bytes, opaque effect arguments or arbitrary filters.
- **Tracks.** `v1`, `a1` and `c1` exist by default and you can add named tracks. A video clip previews with its own file's sound. Separate audio clips can be edited but not rendered yet.
- **Time.** Endpoints are integer milliseconds and half-open. Speed is 0.25–4 with thousandth precision and must yield whole timeline milliseconds. Split points must map exactly to whole source milliseconds. Audio gain is linear, 0–8.
- **Edits.** `trim` keeps the clip's timeline start. `split` takes an absolute timeline point and an ID for the new right half. `rippleDelete` closes the gap only on that track. `moveClip` cannot change a clip's track kind. `addCaption` uses a caption lane. Dissolve and wipe transitions join adjacent video clips. `setEffect` replaces an effect by ID or appends it; upscale and frame-generation nodes carry model hashes and typed parameters.
- **Batches.** IDs are caller-allocated. Bounds, references, duplicate IDs, stream kinds, effects and same-track overlap are checked on the final state of each atomic batch. Each batch returns one net patch plus its inverse; transient IDs never leak into it.
- **Caps.** Up to 128 assets, 32 tracks, 512 clips, 512 captions, 512 transitions, 8 effects per clip, 64 edits per call, a 512 KiB graph and 32 KiB descriptions (see [`src/model.ts`](src/model.ts)). These are conservative prototype guardrails, not measured memory limits. `describe` returns a byte-bounded summary that puts counts, lanes and time-ordered clips first.

## Limits

This is a prototype, and it is explicit about what it does not do.

- **Rendering is narrow.** Only a single contiguous video lane renders, from one or more host-owned MOV/MP4 files, at 1× speed, with hard cuts and ordered mirror/grayscale effects. Up to 24 segments, each at least 67 ms, totalling 30 s or less. A poster is the first output frame.
- **It is a preview, not a master.** Output is at most 480 pixels on the long side, at 30000/1001 fps, in MPEG-4 Part 2 with AAC. FFmpeg-based players decode that; most browsers do not, so convert it for the web. HDR clips are not tone-mapped and can look flat. A mono clip plays about 3 dB quieter per channel in the stereo output. Hard cuts have no audio fade, so a click is possible. The sound can run up to one AAC frame (about 21 ms) past the timeline. Clips rotated by anything other than quarter turns are refused. Each file is decoded from its start, so a trim late in a long 4K clip is slow.
- **Everything else is refused, not dropped.** Gaps, layers, separate audio clips, captions, transitions, GPU/model nodes and retiming can be edited but return `UnsupportedRender` when planned.
- **No production story yet.** There is no cross-machine codec bit-exactness, GPU worker, multi-tenant media ACLs, distributed job queue, remote object store, production host configuration, generated release contract or deployment. The local backend trusts the host-owned input and cache directory. The service binding is not a general upload or arbitrary-command service.
- **No compatibility promise.** `video-v1` and `deckard-v2` are local prototype identities with no migration path. Keep this checkout and its matching Brain revision if you reopen local journals.

## Repository map

| Path | What it is |
|---|---|
| [`src/index.ts`](src/index.ts) | The standalone Kit: `kit`, `planRender`, `trace`, `describe`, `checkpoint` |
| [`src/model.ts`](src/model.ts) | Timeline and edit schemas, caps and error codes |
| [`src/timeline.ts`](src/timeline.ts) | Edit semantics, normalization, integrity checks and patches |
| [`src/render.ts`](src/render.ts) | Timeline-to-plan compiler for the Deckard preview |
| [`src/brain.ts`](src/brain.ts) | Optional Brain backend and validated client |
| [`src/executor.ts`](src/executor.ts), [`src/local.ts`](src/local.ts) | Local `JobExecutor` and the Node-only Deckard bridge |
| [`worker/index.ts`](worker/index.ts) | Local workerd host with private RPC |
| [`consumer/`](consumer/) | The isolated consumer used by `test:standalone` |
| [`test/`](test/), [`scripts/`](scripts/) | Tests and proof harnesses |
| [`native/`](native/) | Deckard build and fixture scripts, plus license notices |

## License

ChiselKit Video's own code and documentation are released under the [MIT License](LICENSE), Copyright (c) 2026 Intentionality Software.

Deckard/FFmpeg is a separate, unmodified upstream project ([timsoret/deckard-ffmpeg](https://github.com/timsoret/deckard-ffmpeg) at `711a7e0d6e0385b75f21b073873561b4479588c9`) licensed LGPL-2.1-or-later and used only as an external process. Its notices are preserved in [`native/notices/`](native/notices/) and are not covered by the MIT License. No native source, binaries or fixture are embedded in the Worker. Keep all Deckard LGPL-2.1+ notices in `native/notices/`.

The Flower fixture is CC0 1.0 ([`native/notices/flower-LICENSE`](native/notices/flower-LICENSE)), from the MDN Interactive Examples contributors, and is downloaded by [`native/fixture.sh`](native/fixture.sh), not stored here. The iPhone clip used by the tests is [*IMG_2479 squeaking*](https://archive.org/details/IMG2479Squeaking), marked public domain by its uploader on the Internet Archive and downloaded the same way.

---

## ChiselKit

ChiselKit is a family of headless, deterministic document and tool engines built for both AI agents and people:

- [ChiselKit Brain](https://github.com/IntentionalitySoftware/chiselkit-brain) — Optional TypeScript runtime for journals, snapshots, undo, and external jobs.
- [ChiselKit Calendar](https://github.com/IntentionalitySoftware/chiselkit-calendar) — Headless RFC 5545 calendar, recurrence, time-zone, and slot-finding engine.
- [ChiselKit Deck](https://github.com/IntentionalitySoftware/chiselkit-deck) — Early prototypes for measured-fit slide layouts and editable PPTX/PDF export.
- [ChiselKit Diagram](https://github.com/IntentionalitySoftware/chiselkit-diagram) — Feasibility research and plan for semantic graph editing and layout.
- [ChiselKit Doc](https://github.com/IntentionalitySoftware/chiselkit-doc) — Headless Word and Markdown review engine with proposals and replay.
- [ChiselKit Ledger](https://github.com/IntentionalitySoftware/chiselkit-ledger) — Phase 0 contract and verified fixtures for double-entry accounting.
- [ChiselKit Plan](https://github.com/IntentionalitySoftware/chiselkit-plan) — Stage 0 specification and verified reference for project scheduling.
- [ChiselKit Sheet](https://github.com/IntentionalitySoftware/chiselkit-sheet) — Headless Rust/WASM spreadsheet engine compatible with Excel formulas.
- [ChiselKit Video](https://github.com/IntentionalitySoftware/chiselkit-video) — Headless timeline editor prototype with deterministic render planning.
