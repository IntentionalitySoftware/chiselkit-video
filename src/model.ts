import { z } from "zod";

export const limits = {
  assets: 128, tracks: 32, clips: 512, captions: 512, transitions: 512,
  effects: 8, edits: 64, captionChars: 512, graphBytes: 512 * 1024,
  describeBytes: 32 * 1024, timelineMs: 86_400_000, renderClips: 24, renderMs: 30_000,
  displayPixels: 16_384, previewEdge: 480,
} as const;

const obj = z.strictObject;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const ms = z.number().int().min(0).max(limits.timelineMs);
export const hash = z.string().regex(/^[0-9a-f]{64}$/);
const kind = z.enum(["video", "audio"]);
const pixels = z.number().int().min(1).max(limits.displayPixels);
const asset = obj({
  id: hash, size: z.number().int().positive().safe(), mediaType: z.enum(["video/mp4", "audio/mp4", "audio/wav"]),
  durationMs: ms.positive(), streams: z.array(kind).min(1).max(2),
  display: obj({ width: pixels, height: pixels }).optional(),
});
const track = obj({ id, kind: z.enum(["video", "audio", "caption"]) });
export const effect = z.discriminatedUnion("kind", [
  obj({ id, kind: z.literal("grayscale") }),
  obj({ id, kind: z.literal("hflip") }),
  obj({ id, kind: z.literal("upscale"), model: hash, factor: z.union([z.literal(2), z.literal(4)]) }),
  obj({ id, kind: z.literal("frameGen"), model: hash, targetFps: z.number().int().min(1).max(240) }),
]);
export const speed = z.number().min(0.25).max(4).refine(v => Math.round(v * 1000) / 1000 === v);
const clip = obj({
  id, track: id, source: hash, inMs: ms, outMs: ms, startMs: ms,
  speed, gain: z.number().min(0).max(8), effects: z.array(effect).max(limits.effects),
});
const caption = obj({
  id, track: id, startMs: ms, endMs: ms, text: z.string().trim().min(1).max(limits.captionChars),
});
const transition = obj({
  id, from: id, to: id, kind: z.enum(["dissolve", "wipe"]), durationMs: ms.positive(),
});
export const graph = obj({
  assets: z.array(asset).max(limits.assets),
  tracks: z.array(track).max(limits.tracks),
  clips: z.array(clip).max(limits.clips),
  captions: z.array(caption).max(limits.captions),
  transitions: z.array(transition).max(limits.transitions),
});
export type Timeline = z.infer<typeof graph>;
export type Clip = z.infer<typeof clip>;
export type Asset = z.infer<typeof asset>;
export const empty = (): Timeline => ({
  assets: [], tracks: [{ id: "a1", kind: "audio" }, { id: "c1", kind: "caption" },
    { id: "v1", kind: "video" }], clips: [], captions: [], transitions: [],
});

export const collections = graph.keyof().options;
const patch = obj({
  put: graph,
  remove: obj({
    assets: z.array(hash).max(limits.assets), tracks: z.array(id).max(limits.tracks),
    clips: z.array(id).max(limits.clips), captions: z.array(id).max(limits.captions),
    transitions: z.array(id).max(limits.transitions),
  }),
});
export type Patch = z.infer<typeof patch>;
export const editsSchema = z.array(z.discriminatedUnion("op", [
  obj({ op: z.literal("addAsset"), asset }),
  obj({ op: z.literal("addTrack"), track }),
  obj({ op: z.literal("addClip"), clip: clip.extend({
    speed: speed.default(1), gain: clip.shape.gain.default(1), effects: clip.shape.effects.default([]),
  }) }),
  obj({ op: z.literal("trim"), id, inMs: ms, outMs: ms }),
  obj({ op: z.literal("split"), id, atMs: ms, rightId: id }),
  obj({ op: z.literal("rippleDelete"), id }),
  obj({ op: z.literal("moveClip"), id, startMs: ms, track: id.optional() }),
  obj({ op: z.literal("addCaption"), caption }),
  obj({ op: z.literal("setEffect"), id, effect }),
  obj({ op: z.literal("removeEffect"), id, effectId: id }),
  obj({ op: z.literal("addTransition"), transition }),
  obj({ op: z.literal("removeTransition"), id }),
  obj({ op: z.literal("patch"), patch }),
])).min(1).max(limits.edits);
export type Edit = z.input<typeof editsSchema>[number];
export type ParsedEdit = z.output<typeof editsSchema>[number];

export class VideoError extends Error {
  code: "InvalidEdit" | "VideoTooLarge" | "UnsupportedRender";
  constructor(code: VideoError["code"], message: string) {
    super(message);
    this.code = code;
  }
}
export function check<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new VideoError(issue.code === "too_big" ? "VideoTooLarge" : "InvalidEdit",
    `Invalid ${issue.path.join(".") || "input"} (${issue.code})`);
}

export const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export const byTime = (a: Clip, b: Clip) => a.startMs - b.startMs || byId(a, b);
export const duration = (c: Clip) => (c.outMs - c.inMs) * 1000 / Math.round(c.speed * 1000);
export const sourceTime = (c: Clip, atMs: number) =>
  c.inMs + (atMs - c.startMs) * Math.round(c.speed * 1000) / 1000;
