import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "../src/local.ts";

const output = "proof/brain";
const proof = JSON.parse(await readFile(join(output, "workerd-proof.json"), "utf8"));
const input = await readFile(join(output, "edited.mp4"));
assert.equal(sha256(input), proof.cut.ticket.artifactRefs[0].sha256);
execFileSync("native/bin/ffmpeg", [
  "-nostdin", "-v", "error", "-y", "-threads", "1", "-i", "pipe:0", "-c:a", "copy", "-r", "30000/1001",
  "-pix_fmt", "yuv420p", "-c:v", "h264_videotoolbox", "-b:v", "1500k", "-movflags", "+faststart",
  join(output, "playback.mp4"),
], { input, timeout: 30_000 });
const result = JSON.parse(execFileSync("native/bin/ffprobe", [
  "-v", "error", "-count_frames", "-show_entries", "stream=codec_name,width,height,duration,nb_read_frames",
  "-print_format", "json", join(output, "playback.mp4"),
], { encoding: "utf8" }));
const [picture, sound] = result.streams;
assert.deepEqual(picture, {
  codec_name: "h264", width: 480, height: 270, duration: "3.003000", nb_read_frames: "90",
});
assert.equal(sound.codec_name, "aac");
console.log("Playback derivative:", picture, sound);
