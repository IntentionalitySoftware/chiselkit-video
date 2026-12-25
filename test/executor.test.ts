import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { JobExecutor, JobRequest } from "@chiselkit/brain";
import { openNodeBrain } from "@chiselkit/brain/node";
import { empty } from "../src/index.ts";
import { prepareJob, submitPreview, video, videoClient } from "../src/brain.ts";
import { localExecutor } from "../src/executor.ts";
import { apply } from "../src/timeline.ts";
import { ctx, unwrap } from "../scripts/exercise.ts";
import { asset, importClip, media, twoFileCut } from "./scenario.ts";

const timeline = apply(empty(), importClip(asset));

test("an injected test executor sees the semantic request, never the caller's delivery controls", async () => {
  const calls: JobRequest[] = [];
  const artifactRefs = [{ sha256: "b".repeat(64), mediaType: "image/png", size: 10 }];
  const stub: JobExecutor = {
    version: "stub-v1",
    async execute(request) {
      calls.push(request);
      return { ok: true, value: { artifactRefs } };
    },
    async status() { return { ok: true, value: { progress: 1 } }; },
    async cancel() {},
  };
  const directory = await mkdtemp(".proof-stub-");
  const runtime = openNodeBrain({ directory, backend: video, executor: stub });
  try {
    const brain = videoClient(runtime);
    const rev = unwrap(await brain.create(ctx(), { state: timeline }));
    const request = { at: rev.tx, requestId: 1, mode: "poster" as const };
    const ticket = unwrap(await submitPreview(brain, ctx(), request));
    assert.deepEqual(ticket.artifactRefs, artifactRefs);
    assert.deepEqual(unwrap(await submitPreview(brain, ctx(), request)), ticket);
    assert.deepEqual(calls, [{
      ...unwrap(prepareJob({ ...rev, state: timeline }, { mode: "poster" })), key: ticket.key,
      planHash: ticket.planHash, backendVersion: stub.version, organization: "video", canvas: "lab", artifact: "cut",
    }]);
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("local executor exposes progress, cancellation, deduplication and durable completion", async () => {
  const directory = await mkdtemp(".proof-executor-");
  try {
    const executor = localExecutor(directory);
    const plan = unwrap(prepareJob({ state: timeline, tx: "1", digest: "d".repeat(64), engine: video.version }, { mode: "poster" }));
    const job: JobRequest = { ...plan, key: "a".repeat(64), planHash: "b".repeat(64), backendVersion: executor.version,
      organization: "video", canvas: "lab", artifact: "cut" };
    assert.equal((await executor.status(job.key)).ok, false);
    const first = executor.execute(job);
    assert.equal(unwrap(await executor.status(job.key)).progress, 0.1);
    await executor.cancel(job.key);
    const cancelled = await first;
    assert.equal(!cancelled.ok && cancelled.code, "Cancelled");
    const retry = executor.execute(job);
    assert.equal(executor.execute(job), retry);
    const result = unwrap(await retry);
    assert.equal(result.artifactRefs[0]!.mediaType, "image/png");
    const reopened = localExecutor(directory);
    assert.equal(unwrap(await reopened.status(job.key)).progress, 1);
    assert.deepEqual(unwrap(await reopened.execute(job)), result);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a two-file Brain job is keyed by its files and plan, reuses its result and refuses older backends", async () => {
  const directory = await mkdtemp(".proof-files-");
  let executions = 0;
  const store = `${directory}/media`;
  const local = localExecutor(store, { inputs: media });
  const executor: JobExecutor = { ...local, execute(job) { executions++; return local.execute(job); } };
  const runtime = openNodeBrain({ directory: `${directory}/brain`, backend: video, executor });
  try {
    const brain = videoClient(runtime);
    const first = unwrap(await brain.create(ctx(), { state: apply(empty(), twoFileCut) }));
    const ticket = unwrap(await submitPreview(brain, ctx(), { at: first.tx, requestId: 1, mode: "cut" }));
    assert.equal(ticket.status, "completed", JSON.stringify(ticket));
    const repeat = unwrap(await submitPreview(brain, ctx(), { at: first.tx, requestId: 2, mode: "cut" }));
    assert.deepEqual(repeat, ticket);
    assert.equal(executions, 1);
    const moved = unwrap(await brain.apply(ctx(), { requestId: 1, baseTx: first.tx,
      edits: [{ op: "trim", id: "again", inMs: 5200, outMs: 7000 }] }));
    const revised = unwrap(await submitPreview(brain, ctx(), { at: moved.tx, requestId: 3, mode: "cut" }));
    assert.equal(revised.status, "completed");
    assert.notEqual(revised.key, ticket.key);
    assert.notDeepEqual(revised.artifactRefs, ticket.artifactRefs);

    const spec = unwrap(prepareJob(unwrap(await brain.read(ctx(), { at: first.tx })), { mode: "cut" }));
    const job: JobRequest = { ...spec, key: ticket.key, planHash: ticket.planHash, backendVersion: local.version,
      organization: "video", canvas: "lab", artifact: "cut" };
    const offline = localExecutor(store, { inputs: ["missing.mov"] });
    assert.deepEqual(unwrap(await offline.execute(job)).artifactRefs, ticket.artifactRefs);
    const uncached = await offline.execute({ ...job, key: "c".repeat(64) });
    assert.equal(!uncached.ok && uncached.code, "RenderFailed");
    const old = await local.execute({ ...job, backendVersion: "deckard-711a7e0d-preview-v1" });
    assert.equal(!old.ok && old.code, "UnsupportedRender");
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});
