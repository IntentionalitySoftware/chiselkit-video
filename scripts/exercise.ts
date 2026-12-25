import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallerContext, Brain, JobExecutor, JobRequest, Json, Outcome } from "@chiselkit/brain";
import { empty, limits, normalize } from "../src/index.ts";
import { prepareJob, submitPreview } from "../src/brain.ts";
import { apply } from "../src/timeline.ts";
import { parsePlan } from "../src/render.ts";
import { probeFixture, probeInput, render } from "../src/local.ts";
import { localExecutor, readOutput } from "../src/executor.ts";
import { agentEdits, asset, clip, importClip, media as files, phone, twoFileCut } from "../test/scenario.ts";

export const ctx = (artifact = "cut"): CallerContext => ({
  version: 1, issuedAt: Date.now(), organization: "video", canvas: "lab", artifact,
  actor: { kind: "agent", id: "editor", label: "Timeline agent" }, role: "editor",
});

export function unwrap<T>(result: Outcome<T>): T {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.value;
}

export function observeBridge(directory: string) {
  const local = localExecutor(directory, { inputs: files });
  const invocations: Pick<JobRequest, "kind" | "capabilities" | "key" | "backendVersion" | "pinnedRevision">[] = [];
  const bridge: JobExecutor = {
    ...local,
    execute(job) {
      const { kind, capabilities, key, backendVersion, pinnedRevision } = job;
      invocations.push({ kind, capabilities, key, backendVersion, pinnedRevision });
      return local.execute(job);
    },
  };
  return {
    bridge,
    verify(proof: Awaited<ReturnType<typeof exercise>>) {
      assert.deepEqual(invocations, [proof.baseline, proof.poster, proof.cut, proof.phones].map(({ ticket }) => ({
        kind: ticket.kind, capabilities: { hardware: "cpu", runtime: "deckard-ffmpeg" },
        key: ticket.key, backendVersion: ticket.backendVersion, pinnedRevision: ticket.pinnedRevision,
      })));
      return invocations;
    },
  };
}

async function checkLimits(brain: Brain) {
  const input = empty();
  input.assets.push(asset);
  for (let i = 0; i < limits.clips; i++) {
    input.clips.push({ ...clip, id: `clip${i}`, startMs: i * 5005, gain: 1, speed: 1, effects: [] });
    input.captions.push({ id: `caption${i}`, track: "c1", text: "a".repeat(512),
      startMs: i * 5005, endMs: (i + 1) * 5005 });
  }
  const open = unwrap(await brain.create(ctx("limits"), { state: input }));
  const over = await brain.apply(ctx("limits"), { requestId: 1, edits: [
    { op: "addClip", clip: { ...clip, startMs: limits.clips * 5005 } },
  ] });
  assert.equal(!over.ok && over.code, "VideoTooLarge");
  assert.deepEqual(unwrap(await brain.head(ctx("limits"))), open);
  const description = unwrap(await brain.describe(ctx("limits"), { budget: 2048 }));
  const descriptionBytes = Buffer.byteLength(JSON.stringify(description));
  assert.ok(descriptionBytes <= 2048);
  return { clips: input.clips.length, captions: input.captions.length, graphBytes: Buffer.byteLength(JSON.stringify(input)),
    descriptionBytes, extraClip: !over.ok && over.code };
}

export async function exercise(brain: Brain, directory: string, output: string) {
  const media = await probeFixture();
  assert.deepEqual(media, asset);
  const created = unwrap(await brain.create(ctx(), { state: empty() }));
  const imported = unwrap(await brain.apply(ctx(), {
    requestId: 1, baseTx: created.tx, edits: importClip(media) as Json[],
  }));
  const write = { requestId: 2, baseTx: imported.tx, edits: agentEdits as Json[] };
  const edited = unwrap(await brain.apply(ctx(), write));
  assert.deepEqual(unwrap(await brain.apply(ctx(), write)), edited);
  assert.ok(edited.changes && edited.previous);
  const mismatch = await brain.apply(ctx(), { ...write, edits: [agentEdits[0] as Json] });
  assert.equal(!mismatch.ok && mismatch.code, "RequestMismatch");
  const conflict = await brain.apply(ctx(), { ...write, requestId: 3 });
  assert.equal(!conflict.ok && conflict.code, "Conflict");
  const before = unwrap(await brain.read(ctx(), { at: imported.tx }));
  const after = unwrap(await brain.read(ctx()));
  assert.deepEqual(normalize(after.state), apply(normalize(before.state), edited.changes.edits));
  assert.deepEqual(unwrap(await brain.verifyIntegrity(ctx())), []);
  const description = unwrap(await brain.describe(ctx(), { budget: 1024 }));
  assert.ok(Buffer.byteLength(JSON.stringify(description)) <= 1024);
  const trace = unwrap(await brain.trace(ctx(), { query: { track: "v1", atMs: 1001 } }));
  assert.deepEqual(trace, { clip: "ending", source: media.id, sourceMs: 3003, gain: 1, effects: [] });
  const provenance = unwrap(await brain.lastEdited(ctx()));
  assert.deepEqual(provenance.actor, ctx().actor);
  const fork = unwrap(await brain.fork(ctx(), { requestId: 4, at: edited.tx, target: ctx("alternate") }));
  const undo = unwrap(await brain.apply(ctx("alternate"), {
    requestId: 1, baseTx: fork.tx, edits: edited.previous,
  }));
  assert.deepEqual(unwrap(await brain.read(ctx("alternate"))).state, before.state);
  assert.deepEqual(unwrap(await brain.read(ctx())), after);
  assert.equal(undo.digest, before.digest);
  const redo = unwrap(await brain.revertTo(ctx("alternate"), {
    requestId: 2, baseTx: undo.tx, tx: fork.tx, diffLimit: 0,
  }));
  assert.equal(redo.digest, after.digest);
  assert.equal(redo.truncated, true);
  assert.equal(redo.changes, null);
  assert.deepEqual(unwrap(await brain.read(ctx("alternate"))).state, after.state);
  await mkdir(output, { recursive: true });

  async function preview(revision: typeof before, mode: "poster" | "cut", requestId: number, file: string,
    context = ctx) {
    const plan = unwrap(prepareJob(revision, { mode }));
    const request = { at: revision.tx, requestId, mode };
    const ticket = unwrap(await submitPreview(brain, context(), request));
    assert.equal(ticket.status, "completed", JSON.stringify(ticket));
    assert.ok(ticket.artifactRefs && ticket.artifactRefs.length === 1);
    assert.deepEqual(ticket.pinnedRevision, { tx: revision.tx, digest: revision.digest });
    assert.deepEqual(ticket.capabilities, plan.capabilities);
    assert.deepEqual(unwrap(await brain.jobStatus(context(), { key: ticket.key })), ticket);
    assert.deepEqual(unwrap(await submitPreview(brain, context(), request)), ticket);
    assert.deepEqual(unwrap(await submitPreview(brain, context(), { ...request, requestId: requestId + 10 })), ticket);
    const data = await readOutput(directory, ticket.artifactRefs[0]!);
    const fresh = await render(parsePlan(plan.plan), undefined, plan.inputRefs, { inputs: files });
    assert.deepEqual(fresh.data, data);
    await writeFile(join(output, file), data);
    return { plan, ticket, independentRerender: fresh.ref, nativeFiltergraph: fresh.graph };
  }

  const baseline = await preview(before, "poster", 1, "before.png");
  const poster = await preview(after, "poster", 2, "edited.png");
  const cut = await preview(after, "cut", 3, "edited.mp4");
  const phones = () => ctx("phones");
  assert.deepEqual((await probeInput({ input: files[1]! })).asset, phone);
  const opened = unwrap(await brain.create(phones(), { state: empty() }));
  const joined = unwrap(await brain.apply(phones(), { requestId: 1, baseTx: opened.tx, edits: twoFileCut as Json[] }));
  const twoFiles = await preview(unwrap(await brain.read(phones(), { at: joined.tx })), "cut", 1, "phones.mp4", phones);
  assert.notEqual(poster.ticket.artifactRefs![0]!.sha256, baseline.ticket.artifactRefs![0]!.sha256);
  const bad = await brain.submitJob(ctx(), {
    ...cut.plan, pinnedRevision: { tx: after.tx, digest: before.digest }, requestId: 20, mode: "sync",
  });
  assert.equal(!bad.ok && bad.code, "RevisionMismatch");
  const tampered = await brain.submitJob(ctx(), {
    ...poster.plan, plan: baseline.plan.plan, requestId: 21, mode: "sync",
  });
  assert.equal(!tampered.ok && tampered.code, "PlanMismatch");
  const catchUp = unwrap(await brain.changesSince(ctx(), { tx: imported.tx }));
  assert.deepEqual(catchUp.changes, [edited.changes]);
  const domain = {
    created, before, agentEdits, edited, catchUp, after, description, trace, actor: provenance.actor, fork, undo, redo,
  };
  return { domain, baseline, poster, cut, phones: twoFiles, wrongDigest: !bad.ok && bad.code, wrongPlan: !tampered.ok && tampered.code,
    bounds: await checkLimits(brain) };
}
