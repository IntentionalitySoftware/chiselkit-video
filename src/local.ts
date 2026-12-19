import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import type { Asset } from "./model.ts";
import { parsePlan, type Plan } from "./render.ts";
import type { RenderSpec } from "./index.ts";

const native = (path: string) => fileURLToPath(new URL(`../native/${path}`, import.meta.url));
const fixture = native("fixtures/input.mp4");
const exec = promisify(execFile);
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export const defaultTimeoutMs = 300_000;

export interface VideoInfo { width: number; height: number; frameRate: string; timeBase: string }
export interface ProbedInput { asset: Asset; video: VideoInfo }

export interface LocalOptions {
  /** Host-owned source file; defaults to native/fixtures/input.mp4. */
  input?: string;
  /** Per-process execFile timeout in milliseconds; defaults to 5 minutes. */
  timeoutMs?: number;
  /** Hash/probe cache; defaults to the shared process-wide cache. Pass null to always re-hash and re-probe. */
  cache?: ProbeCache | null;
}

type Stamp = string;
const stampOf = (s: BigIntStats): Stamp =>
  [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");

export class ProbeCache {
  hits = 0;
  misses = 0;
  readonly #entries = new Map<string, { stamp: Stamp; probed: ProbedInput }>();
  readonly limit: number;
  constructor(limit = 64) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid probe cache limit");
    this.limit = limit;
  }
  get size() { return this.#entries.size; }
  get(path: string, stamp: Stamp): ProbedInput | undefined {
    const entry = this.#entries.get(path);
    if (!entry || entry.stamp !== stamp) {
      this.#entries.delete(path);
      return undefined;
    }
    this.#entries.delete(path);
    this.#entries.set(path, entry);
    return structuredClone(entry.probed);
  }
  set(path: string, stamp: Stamp, probed: ProbedInput) {
    this.#entries.delete(path);
    this.#entries.set(path, { stamp, probed: structuredClone(probed) });
    while (this.#entries.size > this.limit) this.#entries.delete(this.#entries.keys().next().value!);
  }
  delete(path: string) { this.#entries.delete(path); }
  clear() { this.#entries.clear(); }
}

export const defaultProbeCache = new ProbeCache();

function timeoutOf(options: LocalOptions) {
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("Invalid local timeout");
  return timeoutMs;
}

async function run(program: "ffmpeg" | "ffprobe", args: string[], timeoutMs: number, signal?: AbortSignal) {
  try {
    const result = await exec(native(`bin/${program}`), ["-loglevel", "error", ...args], {
      encoding: "buffer", shell: false, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, signal,
    });
    return result.stdout;
  } catch (e) {
    if (!signal?.aborted && (e as { killed?: boolean }).killed) throw new Error(`Local ${program} timed out`);
    throw new Error(`Local ${program} failed`);
  }
}

async function stampFile(path: string) {
  let info;
  try {
    info = await stat(path, { bigint: true });
  } catch {
    throw new Error("Missing local input");
  }
  if (!info.isFile()) throw new Error("Missing local input");
  return { stamp: stampOf(info), size: Number(info.size) };
}

async function hashFile(path: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of createReadStream(path, { signal, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      size += chunk.length;
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("Missing local input");
  }
  return { id: hash.digest("hex"), size };
}

const ratio = (value: unknown) => {
  const match = typeof value === "string" ? /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value) : null;
  return match && Number.isSafeInteger(Number(match[1])) && Number.isSafeInteger(Number(match[2])) ? value as string : null;
};
const dimension = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0 ? value as number : null;

async function inspect(path: string, timeoutMs: number, signal?: AbortSignal): Promise<ProbedInput> {
  const { id, size } = await hashFile(path, signal);
  const probe = await run("ffprobe", ["-protocol_whitelist", "file", "-f", "mov",
    "-show_entries", "stream=codec_type,duration,width,height,avg_frame_rate,r_frame_rate,time_base,start_time",
    "-print_format", "json", path], timeoutMs, signal);
  let streams: Array<Record<string, unknown>>;
  try {
    streams = JSON.parse(probe.toString()).streams;
    if (!Array.isArray(streams)) throw new Error();
  } catch {
    throw new Error("Unsupported local input format");
  }
  const video = streams.find(s => s.codec_type === "video");
  const width = dimension(video?.width);
  const height = dimension(video?.height);
  const frameRate = ratio(video?.avg_frame_rate) ?? ratio(video?.r_frame_rate);
  const timeBase = ratio(video?.time_base);
  const durationMs = Math.round(Number(video?.duration) * 1000);
  if (!video || !width || !height || !frameRate || !timeBase || Number(video.start_time) !== 0
    || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error("Unsupported local input format");
  }
  return {
    asset: { id, size, mediaType: "video/mp4", durationMs,
      streams: streams.some(s => s.codec_type === "audio") ? ["audio", "video"] : ["video"] },
    video: { width, height, frameRate, timeBase },
  };
}

export async function probeInput(options: LocalOptions = {}, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const path = resolve(options.input ?? fixture);
  const timeoutMs = timeoutOf(options);
  const cache = options.cache === undefined ? defaultProbeCache : options.cache;
  const before = await stampFile(path).catch(e => {
    cache?.delete(path);
    throw e;
  });
  const cached = cache?.get(path, before.stamp);
  if (cached) {
    cache!.hits++;
    return { path, stamp: before.stamp, ...cached };
  }
  if (cache) cache.misses++;
  const probed = await inspect(path, timeoutMs, signal);
  const after = await stampFile(path);
  if (after.stamp !== before.stamp || probed.asset.size !== before.size) {
    cache?.delete(path);
    throw new Error("Local input changed during probe");
  }
  cache?.set(path, before.stamp, probed);
  return { path, stamp: before.stamp, ...probed };
}

export async function probeFixture(signal?: AbortSignal, options: LocalOptions = {}): Promise<Asset> {
  return (await probeInput(options, signal)).asset;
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

export async function render(input: Plan, signal?: AbortSignal, inputs?: RenderSpec["inputRefs"],
  options: LocalOptions = {}) {
  const plan = parsePlan(input);
  const timeoutMs = timeoutOf(options);
  const { path, stamp, asset } = await probeInput(options, signal);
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
    "-nostdin", "-threads", "1", "-protocol_whitelist", "file", "-f", "mov", "-i", path,
    "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[out]", "-map_metadata", "-1",
    "-an", "-threads", "1", "-fflags", "+bitexact", "-flags:v", "+bitexact",
    ...(poster ? ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"] :
      ["-c:v", "mpeg4", "-q:v", "4", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"]),
    "pipe:1",
  ], timeoutMs, signal);
  if ((await stampFile(path)).stamp !== stamp) {
    (options.cache === undefined ? defaultProbeCache : options.cache)?.delete(path);
    throw new Error("Local input changed during render");
  }
  if (data.length === 0) throw new Error("Empty local render");
  return { data, graph, ref: { sha256: sha256(data), size: data.length, mediaType: poster ? "image/png" : "video/mp4" } };
}
