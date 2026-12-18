import type { Asset, Edit } from "../src/model.ts";

export const fixtureId = "0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451";
export const asset: Asset = {
  id: fixtureId, durationMs: 5005, streams: ["audio", "video"], mediaType: "video/mp4", size: 1128375,
};
export const clip = { id: "flower", track: "v1", source: fixtureId, startMs: 0, inMs: 0, outMs: 5005 };
export const importClip = (asset: Asset): Edit[] => [
  { op: "addAsset", asset }, { op: "addClip", clip: { ...clip, source: asset.id, outMs: asset.durationMs } },
] satisfies Edit[];
export const agentEdits: Edit[] = [
  { op: "trim", id: "flower", inMs: 1001, outMs: 5005 },
  { op: "split", id: "flower", atMs: 1001, rightId: "discard" },
  { op: "split", id: "discard", atMs: 2002, rightId: "ending" },
  { op: "rippleDelete", id: "discard" },
  { op: "setEffect", id: "flower", effect: { id: "mirror", kind: "hflip" } },
  { op: "setEffect", id: "flower", effect: { id: "mono", kind: "grayscale" } },
] satisfies Edit[];
