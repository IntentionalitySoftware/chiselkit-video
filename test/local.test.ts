import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, copyFile, mkdtemp, rename, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { empty } from "../src/model.ts";
import { apply } from "../src/timeline.ts";
import { compile, type Plan } from "../src/render.ts";
import { defaultTimeoutMs, ProbeCache, probeFixture, probeInput, render } from "../src/local.ts";
import { agentEdits, asset, importClip } from "./scenario.ts";

const cut = compile(apply(apply(empty(), importClip(asset)), agentEdits), { mode: "cut" });
const manifest = [{ sha256: asset.id, size: asset.size, mediaType: asset.mediaType }];

async function scratch(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "chiselkit-video-local-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("repeated renders of an unchanged clip reuse one hash and probe", async () => {
  const cache = new ProbeCache();
  const first = await render(cut, undefined, manifest, { cache });
  assert.deepEqual([cache.misses, cache.hits], [1, 0]);
  const again = await render(cut, undefined, manifest, { cache });
  assert.deepEqual(await probeFixture(undefined, { cache }), asset);
  assert.deepEqual([cache.misses, cache.hits, cache.size], [1, 2, 1]);
  assert.deepEqual(again.data, first.data);
  assert.deepEqual((await render(cut, undefined, manifest, { cache: null })).data, first.data);
  assert.deepEqual([cache.misses, cache.hits], [1, 2]);
  await assert.rejects(render(cut, undefined, [{ ...manifest[0]!, sha256: "a".repeat(64) }], { cache }), /manifest/);
  await assert.rejects(render(cut, undefined, [{ ...manifest[0]!, size: asset.size + 1 }], { cache }), /manifest/);
  assert.deepEqual([cache.misses, cache.hits], [1, 4]);
  await assert.rejects(probeFixture(AbortSignal.abort(), { cache }));
});

test("cache entries are invalidated by mtime, size and inode changes and missing files fail cleanly", async () => {
  await scratch(async dir => {
    const input = join(dir, "clip.mp4");
    await copyFile("native/fixtures/input.mp4", input);
    const cache = new ProbeCache();
    const plan = (id: string): Plan => ({ ...cut, segments: cut.segments.map(s => ({ ...s, source: id })) });
    assert.deepEqual(await probeFixture(undefined, { input, cache }), asset);
    await probeFixture(undefined, { input, cache });
    assert.deepEqual([cache.misses, cache.hits], [1, 1]);

    const later = new Date(Date.now() + 60_000);
    await utimes(input, later, later);
    assert.deepEqual(await probeFixture(undefined, { input, cache }), asset);
    assert.deepEqual([cache.misses, cache.hits], [2, 1]);

    const replacement = join(dir, "replacement.mp4");
    await copyFile(input, replacement);
    await utimes(replacement, later, later);
    const { ino } = await stat(input);
    await rename(replacement, input);
    assert.notEqual((await stat(input)).ino, ino);
    assert.deepEqual(await probeFixture(undefined, { input, cache }), asset);
    assert.deepEqual([cache.misses, cache.hits], [3, 1]);

    await appendFile(input, Buffer.from([0]));
    await assert.rejects(render(cut, undefined, manifest, { input, cache }), /manifest/);
    await assert.rejects(render(cut, undefined, undefined, { input, cache }), /content reference/);
    const changed = await probeFixture(undefined, { input, cache });
    assert.notEqual(changed.id, asset.id);
    assert.equal(changed.size, asset.size + 1);
    assert.deepEqual([cache.misses, cache.hits], [4, 3]);
    assert.ok((await render(plan(changed.id), undefined, undefined, { input, cache })).data.length > 0);

    await rm(input);
    await assert.rejects(probeFixture(undefined, { input, cache }), /Missing local input/);
    await assert.rejects(render(plan(changed.id), undefined, undefined, { input, cache }), /Missing local input/);
    assert.equal(cache.size, 0);
    await assert.rejects(probeFixture(undefined, { input: dir, cache }), /Missing local input/);
  });
});

test("the probe cache is bounded and least recently used entries are evicted first", async () => {
  await scratch(async dir => {
    const [a, b] = [join(dir, "a.mp4"), join(dir, "b.mp4")];
    await copyFile("native/fixtures/input.mp4", a);
    await copyFile("native/fixtures/input.mp4", b);
    const cache = new ProbeCache(1);
    await probeFixture(undefined, { input: a, cache });
    await probeFixture(undefined, { input: b, cache });
    await probeFixture(undefined, { input: a, cache });
    assert.deepEqual([cache.size, cache.misses, cache.hits], [1, 3, 0]);
    cache.clear();
    assert.equal(cache.size, 0);
    assert.throws(() => new ProbeCache(0), /limit/);
  });
});

test("probe validation accepts other resolutions and frame rates", async () => {
  await scratch(async input => {
    input = join(input, "small.mp4");
    execFileSync("native/bin/ffmpeg", [
      "-nostdin", "-v", "error", "-i", "native/fixtures/input.mp4", "-t", "2", "-an",
      "-vf", "scale=320:240", "-r", "25", "-c:v", "mpeg4", "-q:v", "5", "-f", "mp4", input,
    ]);
    const cache = new ProbeCache();
    const { asset: small, video } = await probeInput({ input, cache });
    assert.deepEqual({ width: video.width, height: video.height, frameRate: video.frameRate }, {
      width: 320, height: 240, frameRate: "25/1",
    });
    assert.match(video.timeBase, /^1\/[1-9][0-9]*$/);
    assert.deepEqual({ streams: small.streams, durationMs: small.durationMs }, { streams: ["video"], durationMs: 2000 });
    const plan: Plan = { version: "deckard-v2", mode: "cut", canvas: { width: 480, height: 270 },
      segments: [{ source: small.id, inMs: 0, outMs: 1000, audio: false, filters: ["hflip"] }] };
    const ref = { sha256: small.id, size: small.size, mediaType: small.mediaType };
    const result = await render(plan, undefined, [ref], { input, cache });
    const frame = 480 * 270 * 1.5;
    const decoded = execFileSync("native/bin/ffmpeg", [
      "-v", "error", "-i", "pipe:0", "-map", "0:v:0", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1",
    ], { input: result.data, maxBuffer: 20 * 1024 * 1024 });
    assert.ok(decoded.length > 0 && decoded.length % frame === 0);
    assert.deepEqual([cache.misses, cache.hits], [1, 1]);
  });
});

test("execFile timeout defaults to five minutes, is configurable and stays distinct from cancellation", async () => {
  assert.equal(defaultTimeoutMs, 300_000);
  for (const timeoutMs of [0, -1, 1.5, Infinity, Number.NaN]) {
    await assert.rejects(render(cut, undefined, undefined, { timeoutMs }), /Invalid local timeout/);
  }
  await assert.rejects(probeFixture(undefined, { cache: new ProbeCache(), timeoutMs: 1 }), /ffprobe timed out/);
  const cache = new ProbeCache();
  await probeFixture(undefined, { cache });
  await assert.rejects(render(cut, undefined, undefined, { cache, timeoutMs: 5 }), /ffmpeg timed out/);
  assert.ok((await render(cut, undefined, undefined, { cache, timeoutMs: 60_000 })).data.length > 0);
  const controller = new AbortController();
  const running = render(cut, controller.signal, undefined, { cache, timeoutMs: 60_000 });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(running, /ffmpeg failed/);
});
