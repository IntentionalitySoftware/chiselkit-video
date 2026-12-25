import { z } from "zod";
import { byTime, check, duration, hash, limits, VideoError } from "./model.ts";

import { normalize } from "./timeline.ts";

export const backendVersion = "deckard-711a7e0d-preview-v2";
export const renderRequest = z.strictObject({ mode: z.enum(["poster", "cut"]) });
const ms = z.number().int().min(0).max(limits.timelineMs);
const edge = z.number().int().min(2).max(limits.previewEdge).multipleOf(2);
const segment = z.strictObject({
  source: hash, inMs: ms, outMs: ms, audio: z.boolean(),
  filters: z.array(z.enum(["hflip", "grayscale"])).max(limits.effects),
});
const plan = renderRequest.extend({
  version: z.literal("deckard-v2"),
  canvas: z.strictObject({ width: edge, height: edge }),
  segments: z.array(segment).min(1).max(limits.renderClips),
}).refine(({ segments }) =>
  segments.every(s => s.outMs - s.inMs >= 67)
    && segments.reduce((n, s) => n + s.outMs - s.inMs, 0) <= limits.renderMs);
export type Plan = z.infer<typeof plan>;
export type Size = Plan["canvas"];
export const parsePlan = (input: unknown): Plan => check(plan, input);

/** Largest even-sized picture with the shape of `size` that fits inside `box`. */
export function fit(size: Size, box: Size): Size {
  const scale = Math.min(box.width / size.width, box.height / size.height);
  const even = (n: number) => Math.max(2, 2 * Math.round(n * scale / 2));
  return { width: even(size.width), height: even(size.height) };
}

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
  const assets = new Map(state.assets.map(a => [a.id, a]));
  let cursor = 0;
  const segments = clips.map(c => {
    const track = state.tracks.find(t => t.id === c.track)!;
    if (track.kind !== "video") unsupported("audio tracks; video clips already carry their own sound");
    if (c.track !== clips[0]!.track || c.startMs !== cursor) unsupported("layers or gaps");
    if (c.speed !== 1) unsupported("retiming");
    if (duration(c) < 67) unsupported("sub-67ms clips");
    cursor += duration(c);
    return {
      source: c.source, inMs: c.inMs, outMs: c.outMs, audio: assets.get(c.source)!.streams.includes("audio"),
      filters: c.effects.map(e => e.kind === "hflip" || e.kind === "grayscale" ? e.kind : unsupported(e.kind)),
    };
  });
  if (cursor > limits.renderMs) unsupported(`timelines over ${limits.renderMs} ms`);
  const canvas = fit(assets.get(clips[0]!.source)!.display ?? { width: 16, height: 9 },
    { width: limits.previewEdge, height: limits.previewEdge });
  return parsePlan({ version: "deckard-v2", mode, canvas, segments });
}
