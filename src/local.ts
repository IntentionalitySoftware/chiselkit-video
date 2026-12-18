import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import type { Asset } from "./model.ts";
import { parsePlan, type Plan } from "./render.ts";
import type { RenderSpec } from "./index.ts";

const native = (path: string) => fileURLToPath(new URL(`../native/${path}`, import.meta.url));
const fixture = native("fixtures/input.mp4");
const exec = promisify(execFile);
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

async function run(program: "ffmpeg" | "ffprobe", args: string[], signal?: AbortSignal) {
  try {
    const result = await exec(native(`bin/${program}`), ["-loglevel", "error", ...args], {
      encoding: "buffer", shell: false, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, signal,
    });
    return result.stdout;
  } catch {
    throw new Error(`Local ${program} failed`);
  }
}

export async function probeFixture(signal?: AbortSignal): Promise<Asset> {
  const data = await readFile(fixture, { signal });
  const id = sha256(data);
  const probe = await run("ffprobe", ["-protocol_whitelist", "file", "-f", "mov",
    "-show_entries", "stream=codec_type,duration,width,height,avg_frame_rate,start_time",
    "-print_format", "json", fixture], signal);
  const { streams } = JSON.parse(probe.toString());
  const video = streams.find((s: { codec_type: string }) => s.codec_type === "video");
  if (video?.width !== 960 || video.height !== 540 || video.avg_frame_rate !== "30000/1001"
    || Number(video.start_time) !== 0 || !Number.isFinite(Number(video.duration))) {
    throw new Error("Unsupported local fixture format");
  }
  return { id, size: data.length, mediaType: "video/mp4", durationMs: Math.round(Number(video.duration) * 1000),
    streams: streams.some((s: { codec_type: string }) => s.codec_type === "audio") ? ["audio", "video"] : ["video"] };
}

export function filtergraph(input: Plan): string {
  const { segments } = parsePlan(input);
  const multiple = segments.length > 1;
  const lines: string[] = [];
  if (multiple) lines.push(`[0:v:0]split=${segments.length}${segments.map((_, i) => `[s${i}]`).join("")}`);
  segments.forEach((s, i) => {
    const filters = [
      `trim=start=${s.inMs / 1000}:end=${s.outMs / 1000}`, "setpts=PTS-STARTPTS",
      ...s.filters.map(f => f === "grayscale" ? "format=gray,format=yuv420p" : "hflip"),
      "scale=480:270", "setsar=1",
    ];
    lines.push(`${multiple ? `[s${i}]` : "[0:v:0]"}${filters.join(",")}[v${i}]`);
  });
  const inputs = segments.map((_, i) => `[v${i}]`).join("");
  lines.push(`${inputs}${multiple ? `concat=n=${segments.length}:v=1:a=0,` : ""}fps=30000/1001[out]`);
  return lines.join(";");
}

export async function render(input: Plan, signal?: AbortSignal, inputs?: RenderSpec["inputRefs"]) {
  const plan = parsePlan(input);
  const asset = await probeFixture(signal);
  if (inputs && (inputs.length !== 1 || inputs[0]!.sha256 !== asset.id ||
    inputs[0]!.size !== asset.size || inputs[0]!.mediaType !== asset.mediaType)) {
    throw new Error("Mismatched input manifest");
  }
  if (plan.segments.some(s => s.source !== asset.id || s.outMs > asset.durationMs)) {
    throw new Error("Missing or out-of-bounds content reference");
  }
  const graph = filtergraph(plan);
  const poster = plan.mode === "poster";
  const data = await run("ffmpeg", [
    "-nostdin", "-threads", "1", "-protocol_whitelist", "file", "-f", "mov", "-i", fixture,
    "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[out]", "-map_metadata", "-1",
    "-an", "-threads", "1", "-fflags", "+bitexact", "-flags:v", "+bitexact",
    ...(poster ? ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"] :
      ["-c:v", "mpeg4", "-q:v", "4", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]),
    "pipe:1",
  ], signal);
  if (data.length === 0) throw new Error("Empty local render");
  return { data, graph, ref: { sha256: sha256(data), size: data.length, mediaType: poster ? "image/png" : "video/mp4" } };
}
