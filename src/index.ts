import { z } from "zod";
import { check, duration, graph, limits, sourceTime, VideoError,
  type Clip, type Edit, type Patch, type Timeline } from "./model.ts";
import { apply, changes, normalize, verifyIntegrity } from "./timeline.ts";
import { compile, type Plan } from "./render.ts";

export { empty, limits, VideoError } from "./model.ts";
export type { Asset, Clip, Edit, Patch, Timeline } from "./model.ts";
export { describe, normalize } from "./timeline.ts";
export type { Description, Violation } from "./timeline.ts";
export type { Plan } from "./render.ts";

export type Inputs = { clockMs: number; seed: string; timeZone: string };
export type Outcome<T> = { ok: true; value: T } | { ok: false; code: VideoError["code"]; message: string };
export type Change = { op: "patch"; patch: Patch };
export type Applied = { state: Timeline; changes: Change[]; previous: Change[] };
export type RenderSpec = {
  kind: "frame" | "preview";
  capabilities: { hardware: "cpu"; runtime: "deckard-ffmpeg" };
  version: Plan["version"];
  plan: Plan;
  inputRefs: { sha256: string; size: number; mediaType: string }[];
};

function outcome<T>(fn: () => T): Outcome<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    if (error instanceof VideoError) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

export const kit = {
  version: "video-v1",
  checkpoint(state: Timeline): Timeline { return normalize(state); },
  restore(checkpoint: Timeline): Timeline { return normalize(checkpoint); },
  apply(input: Timeline, edits: Edit[], _inputs: Inputs): Outcome<Applied> {
    return outcome(() => {
      const before = normalize(input);
      const state = apply(before, edits);
      const { patch, previous } = changes(before, state);
      return { state, changes: [{ op: "patch", patch }], previous };
    });
  },
};

export function checkpoint(input: unknown): Outcome<Timeline> {
  return outcome(() => normalize(input));
}

export function inspect(input: unknown) {
  return verifyIntegrity(check(graph, input));
}

const traceQuery = z.strictObject({
  track: z.string(), atMs: z.number().int().min(0).max(limits.timelineMs),
});
type Trace = { clip: string; source: string; sourceMs: number; effects: Clip["effects"]; gain: number }
  | { caption: string } | null;

export function trace(input: unknown, query: unknown): Trace {
  const { track, atMs } = check(traceQuery, query);
  const state = normalize(input);
  const c = state.clips.find(c => c.track === track && atMs >= c.startMs && atMs < c.startMs + duration(c));
  if (c) return { clip: c.id, source: c.source, sourceMs: sourceTime(c, atMs), effects: c.effects, gain: c.gain };
  const caption = state.captions.find(c => c.track === track && atMs >= c.startMs && atMs < c.endMs);
  return caption ? { caption: caption.id } : null;
}

export function planRender(input: unknown, request: unknown): Outcome<RenderSpec> {
  return outcome(() => {
    const state = normalize(input);
    const plan = compile(state, request);
    const sources = new Set(plan.segments.map(s => s.source));
    return {
      kind: plan.mode === "poster" ? "frame" : "preview",
      capabilities: { hardware: "cpu", runtime: "deckard-ffmpeg" },
      version: plan.version, plan,
      inputRefs: state.assets.filter(a => sources.has(a.id)).map(a => ({
        sha256: a.id, size: a.size, mediaType: a.mediaType,
      })),
    };
  });
}
