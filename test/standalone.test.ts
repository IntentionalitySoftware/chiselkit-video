import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { empty, kit, planRender } from "../src/index.ts";
import { isolatedConsumer } from "../scripts/isolated.ts";
import { agentEdits, asset, importClip } from "./scenario.ts";

test("packed Kit alone supports editing, JSON restore, changes, inverse and render planning", async () => {
  const inputs = { clockMs: 1797336000000, seed: "isolated", timeZone: "UTC" };
  const imported = kit.apply(empty(), importClip(asset), inputs);
  assert.ok(imported.ok);
  const initial = imported.value.state;
  const checkpoint = kit.checkpoint(initial);
  const copy = kit.restore(checkpoint);
  copy.clips[0]!.outMs = 42;
  assert.deepEqual(initial, checkpoint);
  assert.equal(checkpoint.clips[0]!.outMs, 5005);
  const expected = kit.apply(initial, agentEdits, inputs);
  assert.ok(expected.ok);
  const scratch = await mkdtemp(join(tmpdir(), "chiselkit-video-test-"));
  try {
    const { result } = await isolatedConsumer(scratch, initial, agentEdits,
      [{ op: "moveClip", id: "ending", startMs: 999 }], inputs);
    assert.deepEqual(result.result, expected);
    assert.deepEqual(result.rejected, { ok: false, code: "InvalidEdit", message: "Overlap: ending" });
    assert.deepEqual(planRender(expected.value.state, { mode: "cut" }), { ok: true, value: result.render });
    assert.deepEqual(result.render.plan.segments.map((s: { inMs: number; outMs: number }) => [s.inMs, s.outMs]),
      [[1001, 2002], [3003, 5005]]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
