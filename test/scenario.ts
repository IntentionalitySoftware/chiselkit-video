import type { Asset, Edit } from "../src/model.ts";

export const fixtureId = "0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451";
export const asset: Asset = {
  id: fixtureId, durationMs: 5005, streams: ["audio", "video"], mediaType: "video/mp4", size: 1128375,
  display: { width: 960, height: 540 },
};
export const phone: Asset = {
  id: "070c123c4cf0c1a662da96615239700ab3da588c9cc31bc720ddf232b46fd070", durationMs: 10328,
  streams: ["audio", "video"], mediaType: "video/mp4", size: 13270067, display: { width: 720, height: 1280 },
};
export const media = ["native/fixtures/input.mp4", "native/fixtures/phone.mov"];
export const twoFileCut: Edit[] = [
  { op: "addAsset", asset: phone }, { op: "addAsset", asset },
  { op: "addClip", clip: { id: "birds", track: "v1", source: phone.id, inMs: 1010, outMs: 3510, startMs: 0 } },
  { op: "addClip", clip: { id: "flower", track: "v1", source: fixtureId, inMs: 1001, outMs: 2002, startMs: 2500 } },
  { op: "addClip", clip: { id: "again", track: "v1", source: phone.id, inMs: 5123, outMs: 7000, startMs: 3501 } },
] satisfies Edit[];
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
