import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { empty } from "../src/model.ts";
import { apply } from "../src/timeline.ts";
import { compile } from "../src/render.ts";
import { filtergraph, probeFixture, render } from "../src/local.ts";
import { asset, agentEdits, importClip } from "./scenario.ts";

const before = apply(empty(), importClip(asset));
const edited = apply(before, agentEdits);
const poster = compile(edited, { mode: "poster" });
const cut = compile(edited, { mode: "cut" });

test("real Deckard probes the exact clip; edited poster matches independent frame selection", async () => {
  assert.deepEqual(await probeFixture(), asset);
  const baseline = await render(compile(before, { mode: "poster" }));
  const result = await render(poster);
  assert.notEqual(result.ref.sha256, baseline.ref.sha256);
  assert.deepEqual((await render(poster)).data, result.data);
  const expected = execFileSync("native/bin/ffmpeg", [
    "-nostdin", "-v", "error", "-threads", "1", "-i", "native/fixtures/input.mp4",
    "-vf", "select=eq(n\\,30),hflip,format=gray,format=yuv420p,scale=480:270,setsar=1",
    "-frames:v", "1", "-c:v", "png", "-threads", "1", "-flags:v", "+bitexact", "-f", "image2pipe", "pipe:1",
  ]);
  assert.deepEqual(result.data, expected);
});

test("fresh MP4s are byte-identical; decode all 90 frames and verify monochrome-to-color cut", async () => {
  const result = await render(cut);
  assert.deepEqual((await render(cut)).data, result.data);
  const decoded = execFileSync("native/bin/ffmpeg", [
    "-v", "error", "-threads", "1", "-i", "pipe:0", "-map", "0:v:0", "-pix_fmt", "yuv420p",
    "-threads", "1", "-f", "rawvideo", "pipe:1",
  ], { input: result.data, maxBuffer: 20 * 1024 * 1024 });
  const pixels = 480 * 270;
  const stride = pixels * 1.5;
  assert.equal(decoded.length, 90 * stride);
  for (let i = 0; i < 90; i++) {
    const uv = decoded.subarray(i * stride + pixels, (i + 1) * stride);
    assert.equal(uv.every(x => Math.abs(x - 128) < 4), i < 30, `unexpected chroma at frame ${i}`);
  }
});

test("native boundary rejects arbitrary filters, paths, stale metadata and missing content", async () => {
  const segment = cut.segments[0]!;
  assert.throws(() => filtergraph({ ...cut, segments: [{ ...segment, filters: ["scale" as "hflip"] }] }, []));
  assert.throws(() => filtergraph({ ...cut, segments: [{ ...segment, source: "/tmp/input.mp4" }] }, []));
  await assert.rejects(render(cut, undefined, []), /manifest/);
  await assert.rejects(render({ ...cut, segments: [{ ...segment, source: "f".repeat(64) }] }), /content reference/);
  await assert.rejects(render({ ...cut, segments: [{ ...segment, outMs: 6000 }] }), /content reference/);
  await assert.rejects(render(cut, AbortSignal.abort()));
});
