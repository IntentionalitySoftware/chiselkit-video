import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { empty, type Edit } from "../src/model.ts";
import { compile, type Plan } from "../src/render.ts";
import { apply } from "../src/timeline.ts";
import { ProbeCache, probeInput, render } from "../src/local.ts";
import { asset, fixtureId, media, phone, twoFileCut } from "./scenario.ts";

const flowerPath = media[0]!;
const phonePath = media[1]!;
const ffmpeg = (args: string[], input?: Buffer) => execFileSync("native/bin/ffmpeg",
  ["-nostdin", "-v", "error", ...args], { input, maxBuffer: 512 * 1024 * 1024, stdio: "pipe" });
const refs = (assets: typeof asset[]) => assets.map(a => ({ sha256: a.id, size: a.size, mediaType: a.mediaType }));
const cut = compile(apply(empty(), twoFileCut), { mode: "cut" });

function pcm(path: string, input?: Buffer) {
  const wav = ffmpeg(["-i", path, "-map", "0:a:0", "-af", "aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo",
    "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"], input);
  const data = wav.subarray(wav.indexOf("data") + 8);
  return Float64Array.from({ length: Math.floor(data.length / 4) }, (_, i) => data.readInt16LE(i * 4) + data.readInt16LE(i * 4 + 2));
}

function bestLag(expected: Float64Array, actual: Float64Array, range: number) {
  let best = { lag: 0, correlation: -1 };
  for (let lag = -range; lag <= range; lag++) {
    let dot = 0, a = 0, b = 0;
    for (let i = range; i < expected.length - range; i++) {
      const x = expected[i]!, y = actual[i + lag]!;
      dot += x * y; a += x * x; b += y * y;
    }
    const correlation = dot / Math.sqrt(a * b);
    if (correlation > best.correlation) best = { lag, correlation };
  }
  return best;
}

function pixels(data: Buffer, { width, height }: { width: number; height: number }) {
  const raw = ffmpeg(["-i", "pipe:0", "-map", "0:v:0", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1"], data);
  const stride = width * height * 1.5;
  assert.equal(raw.length % stride, 0);
  return Array.from({ length: raw.length / stride }, (_, i) => raw.subarray(i * stride, i * stride + width * height));
}
const difference = (a: Buffer, b: Buffer) => a.reduce((sum, x, i) => sum + Math.abs(x - b[i]!), 0) / a.length;

test("a phone clip stored sideways reports its upright size", async () => {
  const { asset: probed, video } = await probeInput({ input: phonePath });
  assert.deepEqual(probed, phone);
  assert.deepEqual([video.width, video.height], [1280, 720]);
});

test("two files cut together keep their shape, and every cut keeps picture and sound together", async () => {
  const result = await render(cut, undefined, refs([phone, asset]), { inputs: media });
  assert.deepEqual((await render(cut, undefined, refs([asset, phone]), { inputs: [...media].reverse() })).data, result.data);
  const { width, height } = cut.canvas;
  const frames = pixels(result.data, cut.canvas);
  assert.equal(frames.length, 162);

  const source = ffmpeg(["-i", phonePath, "-map", "0:v:0", "-vf", "fps=30000/1001,scale=270:480,format=gray",
    "-f", "rawvideo", "pipe:1"]);
  const upright = (n: number) => source.subarray(n * width * height, (n + 1) * width * height);
  const nearest = (frame: Buffer, around: number) => [-3, -2, -1, 0, 1, 2, 3].map(d => around + d)
    .reduce((best, n) => difference(frame, upright(n)) < difference(frame, upright(best)) ? n : best);
  const limited = (frame: Buffer) => Buffer.from(frame.map(y => Math.max(0, Math.min(255, (y - 16) * 255 / 219))));
  for (const [at, sourceMs] of [[2, 1010], [40, 1010], [74, 1010], [106, 5123 - 3501], [161, 5123 - 3501]] as const) {
    const wanted = Math.round((at * 1001 / 30 + sourceMs) * 30 / 1001);
    assert.ok(Math.abs(nearest(limited(frames[at]!), wanted) - wanted) <= 1, `wrong picture at frame ${at}`);
  }

  const flower = ffmpeg(["-i", flowerPath, "-map", "0:v:0", "-vf", "select=eq(n\\,45),scale=270:152,format=yuv420p",
    "-frames:v", "1", "-f", "rawvideo", "pipe:1"]).subarray(0, 270 * 152);
  const middle = frames[75 + 15]!;
  assert.ok(difference(middle.subarray(164 * width, 316 * width), flower) < 6);
  for (const bar of [middle.subarray(0, 160 * width), middle.subarray(320 * width)]) {
    assert.ok(difference(bar, Buffer.alloc(bar.length, 16)) < 1);
  }

  const heard = pcm("pipe:0", result.data);
  const original = pcm(phonePath);
  assert.ok(Math.abs(heard.length - 5378 * 48) <= 1024);
  const window = 12_000;
  for (const [timelineMs, sourceMs] of [[0, 1010], [2250, 3260], [3501, 5123], [5128, 6750]] as const) {
    const { lag, correlation } = bestLag(original.subarray(sourceMs * 48, sourceMs * 48 + window),
      heard.subarray(timelineMs * 48, timelineMs * 48 + window), 960);
    assert.ok(Math.abs(lag) <= 2 && correlation > 0.95, `sound at ${timelineMs} ms is off by ${lag} samples (${correlation})`);
  }
  assert.ok(heard.subarray(2550 * 48, 3450 * 48).every(x => Math.abs(x) < 8));
});

test("many off-grid cuts do not accumulate drift", async () => {
  const step = 813;
  const edits: Edit[] = Array.from({ length: 24 }, (_, i) => ({
    op: "addClip", clip: { id: `c${i}`, track: "v1", source: i % 2 ? fixtureId : phone.id,
      inMs: 137 + i * 83, outMs: 137 + i * 83 + step, startMs: i * step },
  }));
  const plan = compile(apply(empty(), [...twoFileCut.slice(0, 2), ...edits]), { mode: "cut" });
  const { data } = await render(plan, undefined, undefined, { inputs: media });
  assert.equal(pixels(data, plan.canvas).length, Math.ceil(24 * step * 30 / 1001));
  const { lag } = bestLag(pcm(phonePath).subarray((137 + 22 * 83) * 48, (137 + 22 * 83) * 48 + 24_000),
    pcm("pipe:0", data).subarray(22 * step * 48, 22 * step * 48 + 24_000), 960);
  assert.ok(Math.abs(lag) <= 2, `sound drifted ${lag} samples`);
});

test("a cut without any sound has no audio stream and a poster opens on the first clip", async () => {
  const silent: Plan = { ...cut, segments: cut.segments.map(s => ({ ...s, audio: false })) };
  const { data } = await render(silent, undefined, undefined, { inputs: media });
  assert.throws(() => ffmpeg(["-i", "pipe:0", "-map", "0:a:0", "-f", "null", "-"], data));
  const poster = await render({ ...cut, mode: "poster" }, undefined, refs([phone, asset]), { inputs: media });
  assert.equal(poster.ref.mediaType, "image/png");
  assert.deepEqual([poster.data.readUInt32BE(16), poster.data.readUInt32BE(20)], [270, 480]);
});

test("every planned file must be present, unchanged and listed exactly once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chiselkit-video-phone-"));
  try {
    const cache = new ProbeCache();
    const copy = join(dir, "phone.mov");
    await copyFile(phonePath, copy);
    const inputs = [flowerPath, copy];
    const good = refs([phone, asset]);
    const attempt = (manifest: typeof good | undefined, files = inputs) =>
      render({ ...cut, mode: "poster" }, undefined, manifest, { inputs: files, cache });
    await attempt(good);
    await attempt(good, [...inputs, phonePath]);
    for (const manifest of [good.slice(1), [good[0]!, good[0]!], [...good, good[0]!],
      [{ ...good[0]!, size: 1 }, good[1]!]]) await assert.rejects(attempt(manifest), /manifest/);
    await assert.rejects(attempt(good, [flowerPath]), /manifest/);
    await assert.rejects(attempt(undefined, [flowerPath]), /content reference/);
    await assert.rejects(render(cut, undefined, good, { input: copy, inputs, cache }), /either input or inputs/);
    await appendFile(copy, Buffer.from([0]));
    await assert.rejects(attempt(good), /manifest/);
    await rm(copy);
    await assert.rejects(attempt(good), /Missing local input/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
