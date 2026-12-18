import { test } from "node:test";
import assert from "node:assert/strict";
import type { Json } from "@chiselkit/brain";
import { bytes, duration, empty, limits, type Edit } from "../src/model.ts";
import { apply, changes, describe, normalize, verifyIntegrity } from "../src/timeline.ts";
import { prepareJob, video } from "../src/brain.ts";
import { compile } from "../src/render.ts";
import { agentEdits, asset, clip, fixtureId, importClip } from "./scenario.ts";

const original = apply(empty(), importClip(asset));
const result = apply(original, agentEdits);
const inputs = { clockMs: 0, seed: "", timeZone: "UTC" };

test("agent trim + cut + ripple + effects: replay exact net changes and undo", () => {
  const { patch, previous } = changes(original, result);
  assert.deepEqual(verifyIntegrity(result), []);
  assert.deepEqual(patch.put.clips.map(c => [c.id, c.startMs, c.inMs, c.outMs]), [
    ["ending", 1001, 3003, 5005], ["flower", 0, 1001, 2002],
  ]);
  assert.deepEqual(patch.put.assets, []);
  assert.deepEqual(patch.put.tracks, []);
  assert.deepEqual(apply(original, [{ op: "patch", patch }]), result);
  assert.deepEqual(apply(result, previous), original);
  assert.deepEqual(apply(original, agentEdits), result);
  assert.equal(original.clips[0]!.effects.length, 0);
  assert.deepEqual(video.trace!(result, { track: "v1", atMs: 1001 }),
    { clip: "ending", source: fixtureId, sourceMs: 3003, gain: 1, effects: [] });
  assert.equal(video.trace!(result, { track: "v1", atMs: 3003 }), null);
});

test("seeded split/ripple laws: duration, offsets, atomic net diff and inverse", () => {
  let seed = 109;
  for (let i = 0; i < 100; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    const atMs = 1 + seed % 5004;
    const split = apply(original, [{ op: "split", id: "flower", atMs, rightId: "right" }]);
    assert.equal(split.clips.reduce((sum, c) => sum + duration(c), 0), 5005);
    const kept = apply(split, [{ op: "rippleDelete", id: "flower" }]);
    assert.equal(kept.clips[0]!.startMs, 0);
    assert.equal(kept.clips[0]!.inMs, atMs);
    assert.equal(duration(kept.clips[0]!), 5005 - atMs);
    const { patch, previous } = changes(original, kept);
    assert.deepEqual(apply(original, [{ op: "patch", patch }]), kept);
    assert.deepEqual(apply(kept, previous), original);
  }
});

test("gain, speed, captions, track-local ripple and move preserve independent tracks", () => {
  const added = apply(original, [
    { op: "addTrack", track: { id: "v2", kind: "video" } },
    { op: "addClip", clip: { ...clip, id: "music", track: "a1", gain: 0.6, speed: 2, outMs: 5000 } },
    { op: "split", id: "music", atMs: 1000, rightId: "tail" },
    { op: "addCaption", caption: { id: "line", track: "c1", text: "꽃", startMs: 100, endMs: 900 } },
    { op: "moveClip", id: "flower", track: "v2", startMs: 500 },
  ] satisfies Edit[]);
  const next = apply(added, [{ op: "rippleDelete", id: "music" }]);
  const tail = next.clips.find(c => c.id === "tail")!;
  assert.deepEqual([tail.inMs, tail.startMs, tail.gain, duration(tail)], [2000, 0, 0.6, 1500]);
  assert.equal(next.clips[0]!.startMs, 500);
  assert.deepEqual(next.captions, added.captions);
  assert.deepEqual(apply(next, changes(added, next).previous), added);
  assert.throws(() => compile(next, { mode: "cut" }), /captions/);
});

test("transitions follow the outgoing split edge and cannot span gaps", () => {
  const linked = apply(result, [
    { op: "addTransition", transition: { id: "fade", from: "flower", to: "ending", kind: "dissolve", durationMs: 300 } },
    { op: "split", id: "flower", atMs: 500, rightId: "tail" },
  ]);
  assert.equal(linked.transitions[0]!.from, "tail");
  assert.throws(() => apply(linked, [{ op: "moveClip", id: "ending", startMs: 1100 }]), /InvalidTransition/);
  assert.throws(() => compile(linked, { mode: "cut" }), /transitions/);
  assert.deepEqual(apply(linked, [{ op: "rippleDelete", id: "tail" }]).transitions, []);
});

test("integrity reports broken media, trim and overlap; rejected batches do not mutate", () => {
  const corrupt = structuredClone(result);
  corrupt.clips[0]!.source = "f".repeat(64);
  corrupt.clips[0]!.startMs = 1;
  corrupt.clips[1]!.outMs = 6000;
  assert.deepEqual(verifyIntegrity(corrupt).map(i => i.code), ["BrokenRef", "InvalidTrim", "Overlap"]);
  const cases: Json[] = [
    { op: "addClip", clip: { ...clip, id: "overlap" } },
    { op: "addClip", clip: { ...clip, id: "missing", source: "f".repeat(64) } },
    { op: "trim", id: "flower", inMs: 100, outMs: 5100 },
    { op: "split", id: "flower", atMs: 5006, rightId: "tail" },
    { op: "addAsset", asset: { ...asset, id: "/tmp/source.mp4" } },
    { op: "addAsset", asset: { ...asset, id: "b".repeat(64), bytes: "base64" } },
    { op: "addAsset", asset: { ...asset, id: "b".repeat(64), path: "/tmp/source.mp4" } },
  ];
  for (const edit of cases) {
    const attempted = video.apply(original, [{ op: "moveClip", id: "flower", startMs: 1 }, edit], inputs);
    assert.equal(attempted.ok, false);
    assert.deepEqual(original, apply(empty(), importClip(asset)));
  }
});

test("bounded semantic description and graph limits", () => {
  for (let budget = 2; budget < 700; budget++) {
    assert.ok(bytes(describe(result, budget)) <= budget);
  }
  assert.deepEqual(describe(result, 70), { truncated: true });
  assert.ok(JSON.stringify(describe(result, 4096)).includes("ending"));
  const rows = Array.from({ length: limits.captions }, (_, i) => ({
    id: `cap${i}`, text: "꽃".repeat(512), track: "c1", startMs: i, endMs: i + 1,
  }));
  assert.throws(() => normalize({ ...result, captions: rows }), /byte limit/);
  const attempt = video.apply(original, Array(65).fill(agentEdits[0]), inputs);
  assert.equal(!attempt.ok && attempt.code, "VideoTooLarge");
});

test("pinned deterministic plans; GPU nodes, speed, gaps and audio fail explicitly", () => {
  const revision = { tx: "4", digest: "d", engine: "video-v1", state: result };
  const job = prepareJob(revision, { mode: "cut" });
  assert.ok(job.ok);
  assert.deepEqual(job.value.pinnedRevision, { tx: "4", digest: "d" });
  assert.deepEqual(job.value.capabilities, { hardware: "cpu", runtime: "deckard-ffmpeg" });
  assert.ok(!("runner" in job.value));
  assert.deepEqual(job.value.inputRefs, [{ sha256: fixtureId, mediaType: "video/mp4", size: asset.size }]);
  assert.deepEqual(job, prepareJob(structuredClone(revision), { mode: "cut" }));
  for (const state of [
    apply(original, [{ op: "setEffect", id: "flower", effect: { id: "res", kind: "upscale", model: fixtureId, factor: 2 } }]),
    apply(original, [{ op: "setEffect", id: "flower", effect: { id: "rate", kind: "frameGen", model: fixtureId, targetFps: 60 } }]),
    apply(original, [{ op: "moveClip", id: "flower", startMs: 1000 }]),
    apply(original, [{ op: "addClip", clip: { ...clip, id: "audio", track: "a1" } }]),
    apply(empty(), [{ op: "addAsset", asset }, { op: "addClip", clip: { ...clip, speed: 0.5 } }]),
  ]) {
    const unsupported = prepareJob({ ...revision, state }, { mode: "poster" });
    assert.equal(!unsupported.ok && unsupported.code, "UnsupportedRender");
  }
});
