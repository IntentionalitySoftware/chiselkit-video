import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openNodeBrain } from "@chiselkit/brain/node";
import type { CallerContext, Inputs, JobRequest, Json } from "@chiselkit/brain";
import { empty, kit, type Edit, type Timeline } from "../src/index.ts";
import { prepareJob, submitPreview, video, videoClient } from "../src/brain.ts";
import { localExecutor, readOutput } from "../src/executor.ts";
import { probeFixture, render } from "../src/local.ts";
import { parsePlan } from "../src/render.ts";
import { isolatedConsumer } from "./isolated.ts";
import { agentEdits, asset, importClip } from "../test/scenario.ts";
import { unwrap } from "./exercise.ts";

const inputs: Inputs = { clockMs: 1797336000000, seed: "chis-109-fixture", timeZone: "UTC" };
const edits = agentEdits;
const rejectedEdits: Edit[] = [{ op: "moveClip", id: "ending", startMs: 999 }];
const output = resolve("proof/brain");
const scratch = await mkdtemp(join(tmpdir(), "chiselkit-video-proof-"));
const context: CallerContext = {
  version: 1, issuedAt: inputs.clockMs, organization: "video", canvas: "lab", artifact: "cut",
  actor: { kind: "agent", id: "editor", label: "Timeline agent" }, role: "editor",
};

async function withBrain(initial: Timeline) {
  const directory = join(scratch, "db");
  const store = join(scratch, "media");
  await mkdir(store);
  const executor = localExecutor(store);
  const executed: JobRequest[] = [];
  const seen: Inputs[] = [];
  const options = {
    directory, now: () => inputs.clockMs, seed: () => inputs.seed, timeZone: inputs.timeZone,
    backend: {
      ...video,
      apply(state: Json, edits: Json[], actual: Inputs) {
        seen.push(actual);
        return video.apply(state, edits, actual);
      },
    },
    executor: {
      ...executor,
      async execute(job: JobRequest) {
        executed.push(job);
        assert.deepEqual(await readdir(store), []);
        return executor.execute(job);
      },
    },
  };
  let runtime = openNodeBrain(options);
  try {
    const brain = videoClient(runtime);
    const created = unwrap(await brain.create(context, { state: kit.checkpoint(initial) }));
    assert.deepEqual(unwrap(await brain.read(context)).state, initial);
    const write = { requestId: 1, baseTx: created.tx, edits: edits as Json[] };
    const committed = unwrap(await brain.apply(context, write));
    assert.deepEqual(seen, [inputs]);
    assert.deepEqual(unwrap(await brain.apply(context, write)), committed);
    assert.deepEqual(seen, [inputs]);
    assert.ok(committed.changes && committed.previous);
    const read = unwrap(await brain.read(context));
    const rejected = await brain.apply(context, { requestId: 2, baseTx: read.tx, edits: rejectedEdits as Json[] });
    assert.deepEqual(unwrap(await brain.read(context)), read);
    const viewer = await brain.apply({ ...context, role: "viewer" }, write);
    assert.equal(!viewer.ok && viewer.code, "RoleForbidden");
    const catchUp = unwrap(await brain.changesSince(context, { tx: created.tx }));
    assert.deepEqual(catchUp.changes, [committed.changes]);
    const { pinnedRevision, ...spec } = unwrap(prepareJob(read, { mode: "cut" }));
    const ticket = unwrap(await submitPreview(brain, context, { at: read.tx, requestId: 1, mode: "cut" }));
    assert.equal(ticket.status, "completed");
    assert.equal(executed.length, 1);
    assert.deepEqual(executed[0]!.plan, spec.plan);
    assert.deepEqual(ticket.pinnedRevision, pinnedRevision);
    const data = await readOutput(store, ticket.artifactRefs![0]!);
    await runtime.close();
    runtime = openNodeBrain(options);
    assert.deepEqual(unwrap(await runtime.read(context)), read);
    assert.deepEqual(unwrap(await runtime.jobStatus(context, { key: ticket.key })), ticket);
    assert.deepEqual(unwrap(await runtime.read(context, { at: created.tx })).state, initial);
    for (const actual of seen) assert.deepEqual(actual, inputs);
    return {
      data, created, committed, ticket, spec, rejected, observedInputs: seen[0], actor: context.actor,
      result: { ok: true, value: { state: read.state, changes: committed.changes.edits, previous: committed.previous } },
    };
  } finally {
    await runtime.close();
  }
}

try {
  const media = await probeFixture();
  assert.deepEqual(media, asset);
  const initial = unwrap(kit.apply(empty(), importClip(media), inputs)).state;
  const { result, isolation } = await isolatedConsumer(scratch, initial, edits, rejectedEdits, inputs);
  const native = await render(parsePlan(result.render.plan), undefined, result.render.inputRefs);
  const { data, ...brain } = await withBrain(initial);
  assert.deepEqual(result.result, brain.result);
  assert.deepEqual(result.rejected, brain.rejected);
  assert.deepEqual(result.render, brain.spec);
  assert.deepEqual(native.data, data);
  assert.deepEqual(brain.ticket.artifactRefs, [native.ref]);
  const proof = {
    isolation, inputs, initial, edits, rejectedEdits,
    standalone: { result: result.result, rejected: result.rejected, render: result.render, output: native.ref },
    brain,
    verified: {
      identicalResults: true, identicalFailure: true, identicalPlans: true, identicalBytes: true,
      standaloneCheckpointReplayUndo: true, brainReadHistoryCatchUpReopen: true, brainRetryAndViewerPolicy: true,
      media: "Fresh direct Deckard process from isolated plan vs one Brain executor call with empty media store",
    },
  };
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "standalone.mp4"), native.data);
  await writeFile(join(output, "brain.mp4"), data);
  await writeFile(join(output, "parity.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log("Standalone package and Brain match:", isolation.installed, brain.committed.tx, brain.committed.digest, native.ref);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
