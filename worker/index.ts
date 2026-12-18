import { BrainObject, BrainService } from "@chiselkit/brain/cloudflare";
import { client, type CallerContext, type JobExecutor, type BrainMethod, type JobSubmission,
  type Json } from "@chiselkit/brain";
import { video, videoClient } from "../src/brain.ts";
import { backendVersion } from "../src/render.ts";

interface Env {
  ARTIFACTS: DurableObjectNamespace<BrainObject>;
  RENDER: Fetcher;
}

function renderer(binding: Fetcher): JobExecutor {
  async function post<T>(operation: "execute" | "status" | "cancel", input: unknown): Promise<T> {
    const response = await binding.fetch(`https://render.internal/${operation}`, {
      method: "POST", body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("Render service unavailable");
    return response.json<T>();
  }
  return {
    version: backendVersion,
    execute: job => post("execute", job),
    status: key => post("status", { key }),
    cancel: key => post("cancel", { key }),
  };
}

export class VideoObject extends BrainObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, { backend: video, executor: renderer(env.RENDER) });
  }
}

export class VideoService extends BrainService {
  override async call(ctx: CallerContext, method: BrainMethod, input: unknown = {}) {
    if (method !== "create" && method !== "submitJob") return super.call(ctx, method, input);
    if (!input || typeof input !== "object") return { ok: false as const, code: "InvalidRequest", message: "Invalid request" };
    const brain = videoClient(client((caller, operation, data) => super.call(caller, operation, data)));
    return method === "create" ? brain.create(ctx, input as { state: Json }) : brain.submitJob(ctx, input as JobSubmission);
  }
}
export { default } from "@chiselkit/brain/cloudflare";
