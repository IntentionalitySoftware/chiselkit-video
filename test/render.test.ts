import { test } from "node:test";
import assert from "node:assert/strict";
import { empty, kit, planRender, type Asset, type Edit } from "../src/index.ts";
import { fit, parsePlan } from "../src/render.ts";
import { asset, phone, twoFileCut } from "./scenario.ts";

const inputs = { clockMs: 0, seed: "", timeZone: "UTC" };
function plan(edits: Edit[]) {
  const edited = kit.apply(empty(), edits, inputs);
  assert.ok(edited.ok);
  return planRender(edited.value.state, { mode: "cut" });
}
const single = (display?: Asset["display"]) => {
  const { display: _, ...rest } = asset;
  const spec = plan([{ op: "addAsset", asset: display ? { ...rest, display } : rest },
    { op: "addClip", clip: { id: "only", track: "v1", source: asset.id, inMs: 0, outMs: 1000, startMs: 0 } }]);
  assert.ok(spec.ok);
  return spec.value.plan.canvas;
};

test("a two-file cut plans one canvas, each clip's own sound and exactly the files it uses", () => {
  const spec = plan(twoFileCut);
  assert.ok(spec.ok);
  assert.equal(spec.value.version, "deckard-v2");
  assert.deepEqual(spec.value.plan.canvas, { width: 270, height: 480 });
  assert.deepEqual(spec.value.plan.segments.map(s => [s.source, s.inMs, s.outMs, s.audio]), [
    [phone.id, 1010, 3510, true], [asset.id, 1001, 2002, true], [phone.id, 5123, 7000, true],
  ]);
  assert.deepEqual(spec.value.inputRefs, [phone, asset].map(a => ({ sha256: a.id, size: a.size, mediaType: a.mediaType })));
  assert.deepEqual(plan(twoFileCut), spec);
  const reversed = plan([twoFileCut[0]!, twoFileCut[1]!,
    { op: "addClip", clip: { id: "flower", track: "v1", source: asset.id, inMs: 0, outMs: 1000, startMs: 0 } },
    { op: "addClip", clip: { id: "birds", track: "v1", source: phone.id, inMs: 0, outMs: 1000, startMs: 1000 } }]);
  assert.ok(reversed.ok);
  assert.deepEqual(reversed.value.plan.canvas, { width: 480, height: 270 });
});

test("the canvas keeps the first clip's shape; assets without a recorded size keep the 16:9 canvas", () => {
  assert.deepEqual(single({ width: 1920, height: 1080 }), { width: 480, height: 270 });
  assert.deepEqual(single({ width: 1080, height: 1920 }), { width: 270, height: 480 });
  assert.deepEqual(single({ width: 1440, height: 1080 }), { width: 480, height: 360 });
  assert.deepEqual(single({ width: 1080, height: 1080 }), { width: 480, height: 480 });
  assert.deepEqual(single(), { width: 480, height: 270 });
  for (let width = 1; width < 4000; width += 37) for (let height = 1; height < 4000; height += 41) {
    const canvas = fit({ width, height }, { width: 480, height: 480 });
    assert.ok(canvas.width % 2 === 0 && canvas.height % 2 === 0 && Math.max(canvas.width, canvas.height) === 480);
    const scale = 480 / Math.max(width, height);
    assert.ok(Math.abs(canvas.width - Math.max(2, width * scale)) <= 1 && Math.abs(canvas.height - Math.max(2, height * scale)) <= 1);
  }
});

test("sound follows the picture: files without sound plan silence, separate audio clips are refused by name", () => {
  const mute: Asset = { ...asset, streams: ["video"] };
  const spec = plan(twoFileCut.map(e => e.op === "addAsset" && e.asset.id === asset.id ? { ...e, asset: mute } : e));
  assert.ok(spec.ok);
  assert.deepEqual(spec.value.plan.segments.map(s => s.audio), [true, false, true]);
  const separate = plan([...twoFileCut,
    { op: "addClip", clip: { id: "voice", track: "a1", source: phone.id, inMs: 0, outMs: 1000, startMs: 0 } }]);
  assert.ok(!separate.ok);
  assert.equal(separate.code, "UnsupportedRender");
  assert.match(separate.message, /audio tracks; video clips already carry their own sound/);
});

test("plans from the stretched, silent deckard-v1 preview are rejected", () => {
  const spec = plan(twoFileCut);
  assert.ok(spec.ok);
  const { canvas: _, ...old } = spec.value.plan;
  assert.throws(() => parsePlan({ ...old, version: "deckard-v1" }));
  assert.throws(() => parsePlan(old));
  assert.throws(() => parsePlan({ ...spec.value.plan, canvas: { width: 271, height: 480 } }));
  assert.throws(() => parsePlan({ ...spec.value.plan, canvas: { width: 270, height: 482 } }));
});
