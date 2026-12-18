import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, Response } from "miniflare";
import { client, type JobRequest, type Outcome } from "@chiselkit/brain";
import { exercise, observeBridge } from "./exercise.ts";

const output = resolve(process.argv[2] ?? "proof/brain");
const reference = JSON.parse(await readFile(join(output, "node-proof.json"), "utf8"));
const { outputFiles } = await build({
  entryPoints: ["worker/index.ts"], bundle: true, write: false, format: "esm", platform: "browser",
  target: "es2023", external: ["cloudflare:workers"],
});
const temp = await mkdtemp(".proof-");
const media = join(temp, "media");
const { bridge, verify } = observeBridge(media);
let dispatches = 0;
const mf = new Miniflare({
  host: "127.0.0.1", port: 0,
  workers: [
    {
      name: "harness", compatibilityDate: "2026-04-01", modules: true,
      script: `export default {
        async fetch(request, env) {
          const args = await request.json();
          return Response.json(await env.VIDEO.call(...args));
        }
      }`,
      serviceBindings: { VIDEO: { name: "video", entrypoint: "VideoService" } },
    },
    {
      name: "video", compatibilityDate: "2026-04-01",
      modules: [{ type: "ESModule", path: "video.mjs", contents: outputFiles[0]!.text }],
      durableObjects: { ARTIFACTS: { className: "VideoObject", useSQLite: true } },
      serviceBindings: {
        RENDER: async request => {
          const payload = await request.json() as JobRequest;
          switch (new URL(request.url).pathname) {
            case "/execute":
              dispatches++;
              return Response.json(await bridge.execute(payload));
            case "/status": return Response.json(await bridge.status(payload.key));
            case "/cancel":
              await bridge.cancel(payload.key);
              return Response.json(null);
            default: return new Response(null, { status: 404 });
          }
        },
      },
    },
  ],
});
try {
  const service = await mf.getWorker("video");
  assert.equal((await service.fetch("https://video.test/")).status, 404);
  const brain = client(async (...args) => {
    const response = await mf.dispatchFetch("https://harness.test/", { method: "POST", body: JSON.stringify(args) });
    return await response.json() as Outcome<unknown>;
  });
  const proof = await exercise(brain, media, output);
  assert.equal(dispatches, 3);
  const invocations = verify(proof);
  assert.deepEqual({ invocations, ...proof }, reference);
  await writeFile(join(output, "workerd-proof.json"), JSON.stringify({
    matchesNode: true, externalDispatches: dispatches, invocations, ...proof,
  }, null, 2) + "\n");
  console.log("workerd: SQLite DO + private binding matched Node/SQLite", proof.domain.edited.tx, proof.cut.ticket.artifactRefs);
} finally {
  await mf.dispose();
  await rm(temp, { recursive: true, force: true });
}
