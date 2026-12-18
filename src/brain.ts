import { canonical, jsonBackend, type BackendAdapter, type CallerContext, type Brain, type JobSubmission,
  type JobStatus, type Json, type Outcome, type Revision } from "@chiselkit/brain";
import { checkpoint, inspect, kit, planRender, trace } from "./index.ts";
import { delta, describe, normalize } from "./timeline.ts";

export const video: BackendAdapter = {
  ...jsonBackend(kit),
  transition(from, to) {
    return [{ op: "patch", patch: delta(normalize(from), normalize(to)) }];
  },
  describe(input, budget) {
    return describe(normalize(input), budget);
  },
  verifyIntegrity: inspect,
  trace,
};

export function prepareJob(read: Revision & { state: Json }, request: unknown): Outcome<Omit<JobSubmission, "mode" | "requestId">> {
  const render = planRender(read.state, request);
  if (!render.ok) return render;
  return { ok: true, value: { ...render.value, pinnedRevision: { tx: read.tx, digest: read.digest } } };
}

export async function submitPreview(
  brain: Brain, ctx: CallerContext,
  request: { at: string; requestId: number; mode: "poster" | "cut" },
): Promise<Outcome<JobStatus>> {
  const read = await brain.read(ctx, { at: request.at });
  if (!read.ok) return read;
  const job = prepareJob(read.value, { mode: request.mode });
  if (!job.ok) return job;
  return brain.submitJob(ctx, { ...job.value, requestId: request.requestId, mode: "sync" });
}

export function videoClient(brain: Brain): Brain {
  return {
    ...brain,
    async create(ctx, input) {
      const state = checkpoint(input.state);
      return state.ok ? brain.create(ctx, { state: state.value }) : state;
    },
    async submitJob(ctx, input: JobSubmission) {
      if (!input.pinnedRevision) return { ok: false, code: "InvalidRequest", message: "Missing revision" };
      const read = await brain.read(ctx, { at: input.pinnedRevision.tx });
      if (!read.ok) return read;
      if (read.value.digest !== input.pinnedRevision.digest) {
        return { ok: false, code: "RevisionMismatch", message: "Revision digest mismatch" };
      }
      const expected = prepareJob(read.value, { mode: input.kind === "frame" ? "poster" : "cut" });
      if (!expected.ok) return expected;
      const request = { ...expected.value, requestId: input.requestId, mode: input.mode };
      try {
        if (canonical(request) !== canonical(input)) {
          return { ok: false, code: "PlanMismatch", message: "Job does not describe this revision" };
        }
      } catch {
        return { ok: false, code: "InvalidRequest", message: "Invalid job" };
      }
      return brain.submitJob(ctx, request);
    },
  };
}
