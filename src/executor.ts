import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JobExecutor, JobRequest, JobResult, MediaRef, Outcome } from "@chiselkit/brain";
import { hash } from "./model.ts";
import { backendVersion, parsePlan } from "./render.ts";
import { render, sha256, type LocalOptions } from "./local.ts";

export async function readOutput(directory: string, ref: MediaRef) {
  const data = await readFile(join(directory, hash.parse(ref.sha256)));
  if (sha256(data) !== ref.sha256 || data.length !== ref.size) throw new Error("Corrupt local output");
  return data;
}

export function localExecutor(directory: string, options: LocalOptions = {}): JobExecutor {
  const active = new Map<string, { controller: AbortController; done: Promise<Outcome<JobResult>> }>();
  const receipt = (key: string) => join(directory, `${hash.parse(key)}.json`);

  async function execute(job: JobRequest, signal: AbortSignal): Promise<Outcome<JobResult>> {
    try {
      const plan = parsePlan(job.plan);
      if (job.backendVersion !== backendVersion || job.version !== plan.version
        || job.capabilities.hardware !== "cpu" || job.capabilities.runtime !== "deckard-ffmpeg"
        || job.kind !== (plan.mode === "poster" ? "frame" : "preview")) {
        return { ok: false, code: "UnsupportedRender", message: "Unsupported job" };
      }
      const path = receipt(job.key);
      try {
        const ref = JSON.parse(await readFile(path, "utf8")) as MediaRef;
        await readOutput(directory, ref);
        signal.throwIfAborted();
        return { ok: true, value: { artifactRefs: [ref] } };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      const { data, ref } = await render(plan, signal, job.inputRefs, options);
      signal.throwIfAborted();
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, ref.sha256), data);
      signal.throwIfAborted();
      await writeFile(path, JSON.stringify(ref));
      return { ok: true, value: { artifactRefs: [ref] } };
    } catch {
      return { ok: false, code: signal.aborted ? "Cancelled" : "RenderFailed", message: "Local job failed" };
    }
  }

  return {
    version: backendVersion,
    execute(job) {
      const running = active.get(job.key);
      if (running) return running.done;
      const controller = new AbortController();
      const done = execute(job, controller.signal).finally(() => active.delete(job.key));
      active.set(job.key, { controller, done });
      return done;
    },
    async status(key) {
      if (active.has(key)) return { ok: true, value: { progress: 0.1 } };
      try {
        await readFile(receipt(key));
        return { ok: true, value: { progress: 1 } };
      } catch {
        return { ok: false, code: "JobNotFound", message: "No local job" };
      }
    },
    async cancel(key) {
      active.get(key)?.controller.abort();
    },
  };
}
