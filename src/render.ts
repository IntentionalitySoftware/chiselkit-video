import { z } from "zod";
import { byTime, check, duration, hash, limits, VideoError } from "./model.ts";

import { normalize } from "./timeline.ts";

export const backendVersion = "deckard-711a7e0d-preview-v1";
export const renderRequest = z.strictObject({ mode: z.enum(["poster", "cut"]) });
const ms = z.number().int().min(0).max(limits.timelineMs);
const segment = z.strictObject({
  source: hash, inMs: ms, outMs: ms,
  filters: z.array(z.enum(["hflip", "grayscale"])).max(limits.effects),
});
const plan = renderRequest.extend({
  version: z.literal("deckard-v1"),
  segments: z.array(segment).min(1).max(limits.renderClips),
}).refine(({ segments }) =>
  segments.every(s => s.outMs - s.inMs >= 67)
    && segments.reduce((n, s) => n + s.outMs - s.inMs, 0) <= limits.renderMs);
export type Plan = z.infer<typeof plan>;
export const parsePlan = (input: unknown): Plan => check(plan, input);

function unsupported(feature: string): never {
  throw new VideoError("UnsupportedRender", `Deckard preview does not support ${feature}`);
}

export function compile(input: unknown, request: unknown): Plan {
  const { mode } = check(renderRequest, request);
  const state = normalize(input);
  if (state.captions.length) unsupported("captions");
  if (state.transitions.length) unsupported("transitions");
  if (!state.clips.length) unsupported("empty timelines");
  if (state.clips.length > limits.renderClips) unsupported(`more than ${limits.renderClips} clips`);
  const clips = state.clips.sort(byTime);
  let cursor = 0;
  const segments = clips.map(c => {
    const track = state.tracks.find(t => t.id === c.track)!;
    if (track.kind !== "video") unsupported("audio tracks");
    if (c.track !== clips[0]!.track || c.startMs !== cursor) unsupported("layers or gaps");
    if (c.source !== clips[0]!.source) unsupported("multiple media sources");
    if (c.speed !== 1) unsupported("retiming");
    if (duration(c) < 67) unsupported("sub-67ms clips");
    cursor += duration(c);
    return {
      source: c.source, inMs: c.inMs, outMs: c.outMs,
      filters: c.effects.map(e => e.kind === "hflip" || e.kind === "grayscale" ? e.kind : unsupported(e.kind)),
    };
  });
  if (cursor > limits.renderMs) unsupported(`timelines over ${limits.renderMs} ms`);
  return parsePlan({ version: "deckard-v1", mode, segments });
}
