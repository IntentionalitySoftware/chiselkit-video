import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { limits, type Asset } from "./model.ts";
import { fit, parsePlan, type Plan, type Size } from "./render.ts";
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
  /** Host-owned source files for a render, matched to the plan by content hash, never by order or name. */
  inputs?: readonly string[];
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
    return await exec(native(`bin/${program}`), ["-loglevel", "error", ...args], {
      encoding: "buffer", shell: false, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, signal,
    });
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

function displaySize(video: Record<string, unknown>, width: number, height: number): Size | null {
  const sar = /^([1-9][0-9]*):([1-9][0-9]*)$/.exec(String(video.sample_aspect_ratio));
  const wide = Math.max(1, Math.round(sar ? width * Number(sar[1]) / Number(sar[2]) : width));
  const sideData = (video.side_data_list ?? []) as Array<{ rotation?: number }>;
  const turn = Math.abs(sideData.find(d => d.rotation !== undefined)?.rotation ?? 0) % 180;
  if (turn % 90 !== 0 || Math.max(wide, height) > limits.displayPixels) return null;
  return turn ? { width: height, height: wide } : { width: wide, height };
}

async function inspect(path: string, timeoutMs: number, signal?: AbortSignal): Promise<ProbedInput> {
  const { id, size } = await hashFile(path, signal);
  const { stdout } = await run("ffprobe", ["-protocol_whitelist", "file", "-f", "mov",
    "-show_entries", "format=start_time:stream_side_data=rotation:"
      + "stream=codec_type,duration,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,time_base,start_time",
    "-print_format", "json", path], timeoutMs, signal);
  let streams: Array<Record<string, unknown>>;
  let originMs: number;
  try {
    const probe = JSON.parse(stdout.toString());
    streams = probe.streams;
    originMs = Number(probe.format.start_time) * 1000;
    if (!Array.isArray(streams)) throw new Error();
  } catch {
    throw new Error("Unsupported local input format");
  }
  const video = streams.find(s => s.codec_type === "video");
  const width = dimension(video?.width);
  const height = dimension(video?.height);
  const frameRate = ratio(video?.avg_frame_rate) ?? ratio(video?.r_frame_rate);
  const timeBase = ratio(video?.time_base);
  const startMs = Number(video?.start_time) * 1000 - originMs;
  const durationMs = Math.round(startMs + Number(video?.duration) * 1000);
  const display = width && height ? displaySize(video!, width, height) : null;
  if (!video || !width || !height || !display || !frameRate || !timeBase || !(startMs >= 0)
    || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error("Unsupported local input format");
  }
  return {
    asset: { id, size, mediaType: "video/mp4", durationMs,
      streams: streams.some(s => s.codec_type === "audio") ? ["audio", "video"] : ["video"], display },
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

const gridMs = 1001 / 30;
const gridFrame = (atMs: number) => Math.ceil(atMs * 30 / 1001);
const seconds = (atMs: number) => (atMs / 1000).toFixed(6);
const samplesPerMs = 48;

export interface GraphInput { source: string; display: Size }

/**
 * Picture and sound are cut separately against the timeline clock: every segment gets exactly the output frames
 * and 48 kHz samples its milliseconds cover, so rounding in one segment never moves the next one.
 */
export function filtergraph(input: Plan, inputs: readonly GraphInput[]): string {
  const { mode, canvas, segments: all } = parsePlan(input);
  const segments = mode === "poster" ? all.slice(0, 1) : all;
  const sound = mode === "cut" && segments.some(s => s.audio);
  const lines: string[] = [];
  inputs.forEach(({ source }, i) => {
    const tap = (pad: string, stream: string, filter: string, split: string, uses: number[]) => {
      if (!uses.length) return;
      lines.push(`[${i}:${stream}:0]${filter}${split}=${uses.length}${uses.map(n => `[${pad}${n}]`).join("")}`);
    };
    const uses = segments.flatMap((s, n) => s.source === source ? [n] : []);
    tap("s", "v", "", "split", uses);
    tap("t", "a", `aresample=${samplesPerMs * 1000}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,`,
      "asplit", sound ? uses.filter(n => segments[n]!.audio) : []);
  });
  let cursor = 0;
  segments.forEach((s, n) => {
    const lengthMs = s.outMs - s.inMs;
    const first = gridFrame(cursor);
    const frames = gridFrame(cursor + lengthMs) - first;
    const originMs = s.inMs + first * gridMs - cursor;
    const picture = fit(inputs.find(i => i.source === s.source)!.display, canvas);
    const offset = (outer: number, inner: number) => 2 * Math.floor((outer - inner) / 4);
    const padded = picture.width !== canvas.width || picture.height !== canvas.height;
    lines.push(`[s${n}]${[
      "settb=AVTB", `trim=start=${seconds(Math.max(0, s.inMs - 0.5))}:end=${seconds(s.outMs - 0.5)}`,
      `setpts=PTS-${seconds(originMs)}/TB`, "fps=30000/1001:start_time=0",
      "tpad=stop=-1:stop_mode=clone", `trim=end_frame=${frames}`,
      ...s.filters.map(f => f === "grayscale" ? "format=gray,format=yuv420p" : "hflip"),
      `scale=${picture.width}:${picture.height}`, "setsar=1",
      ...(padded ? [`pad=${canvas.width}:${canvas.height}:${offset(canvas.width, picture.width)}:${
        offset(canvas.height, picture.height)}`] : []),
    ].join(",")}[v${n}]`);
    if (sound) {
      const silence = `anullsrc=channel_layout=stereo:sample_rate=${samplesPerMs * 1000}`;
      const end = `atrim=end_sample=${lengthMs * samplesPerMs}`;
      if (s.audio) {
        lines.push(`[t${n}]atrim=start_sample=${s.inMs * samplesPerMs}:end_sample=${s.outMs * samplesPerMs},`
          + `asetpts=PTS-STARTPTS[h${n}]`, `${silence}[z${n}]`, `[h${n}][z${n}]concat=n=2:v=0:a=1,${end}[a${n}]`);
      } else lines.push(`${silence},${end}[a${n}]`);
    }
    cursor += lengthMs;
  });
  const join = (pad: string, streams: string, out: string) =>
    lines.push(`${segments.map((_, n) => `[${pad}${n}]`).join("")}concat=n=${segments.length}:${streams}[${out}]`);
  join("v", "v=1:a=0", "picture");
  if (sound) join("a", "v=0:a=1", "sound");
  return lines.join(";");
}

export async function render(input: Plan, signal?: AbortSignal, inputs?: RenderSpec["inputRefs"],
  options: LocalOptions = {}) {
  const plan = parsePlan(input);
  const timeoutMs = timeoutOf(options);
  if (options.input !== undefined && options.inputs) throw new Error("Use either input or inputs");
  const files: Awaited<ReturnType<typeof probeInput>>[] = [];
  for (const path of options.inputs ?? [options.input ?? fixture]) {
    files.push(await probeInput({ ...options, input: path }, signal));
  }
  const find = (id: string) => files.find(f => f.asset.id === id);
  const sources = [...new Set(plan.segments.map(s => s.source))];
  if (inputs && (inputs.length !== sources.length || new Set(inputs.map(r => r.sha256)).size !== sources.length
    || inputs.some(ref => {
      const asset = sources.includes(ref.sha256) ? find(ref.sha256)?.asset : undefined;
      return !asset || ref.size !== asset.size || ref.mediaType !== asset.mediaType;
    }))) {
    throw new Error("Mismatched input manifest");
  }
  if (plan.segments.some(s => {
    const asset = find(s.source)?.asset;
    return !asset || s.outMs > asset.durationMs || (s.audio && !asset.streams.includes("audio"));
  })) {
    throw new Error("Missing or out-of-bounds content reference");
  }
  const poster = plan.mode === "poster";
  const used = (poster ? sources.slice(0, 1) : sources).map(id => find(id)!);
  const graph = filtergraph(plan, used.map(f => ({ source: f.asset.id, display: f.asset.display! })));
  const totalMs = plan.segments.reduce((sum, s) => sum + s.outMs - s.inMs, 0);
  const { stdout: data, stderr } = await run("ffmpeg", [
    "-nostdin", "-nostats", "-progress", "pipe:2",
    ...used.flatMap(f => ["-threads", "1", "-protocol_whitelist", "file", "-f", "mov", "-i", f.path]),
    "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[picture]",
    ...(graph.endsWith("[sound]") ? ["-map", "[sound]", "-c:a", "aac", "-b:a", "128k", "-flags:a", "+bitexact"] : []),
    "-map_metadata", "-1", "-threads", "1", "-fflags", "+bitexact", "-flags:v", "+bitexact",
    ...(poster ? ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"] :
      ["-c:v", "mpeg4", "-q:v", "4", "-pix_fmt", "yuv420p",
        "-movflags", "frag_keyframe+empty_moov+delay_moov", "-f", "mp4"]),
    "pipe:1",
  ], timeoutMs, signal);
  for (const { path, stamp } of used) {
    if ((await stampFile(path)).stamp !== stamp) {
      (options.cache === undefined ? defaultProbeCache : options.cache)?.delete(path);
      throw new Error("Local input changed during render");
    }
  }
  const frames = Number([...stderr.toString().matchAll(/^frame=\s*(\d+)$/gm)].at(-1)?.[1]);
  if (data.length === 0 || frames !== (poster ? 1 : gridFrame(totalMs))) throw new Error("Incomplete local render");
  return { data, graph, ref: { sha256: sha256(data), size: data.length, mediaType: poster ? "image/png" : "video/mp4" } };
}
