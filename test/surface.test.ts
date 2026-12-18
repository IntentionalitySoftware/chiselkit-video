import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { empty, kit } from "../src/index.ts";

// Workers RPC exposes every name on an entrypoint's or Durable Object's prototype chain below the
// base class, TypeScript private/protected included. Video's Worker may only expose what Brain's
// allow-list grants (tests/surface.test.ts at the pinned revision). Every name found must be listed.
const ALLOWED: Record<string, string[]> = {
  exports: ["VideoObject", "VideoService", "default"],
  default: ["fetch"],
  VideoService: ["call"],
  VideoObject: ["call", "markTombstone", "tombstonePin"],
};
const HIDDEN = ["env", "ctx", "renderer", "post", "video", "prepareJob", "submitPreview", "videoClient",
  "store", "artifact", "backend", "helper", "#store", "#artifact"];
const UNKNOWN = /does not implement the method/;
const workerd: string = createRequire(import.meta.url)("workerd").default;

const entry = (root: string) => `
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import * as worker from "${root}/worker/index.ts";
export { VideoObject, VideoService } from "${root}/worker/index.ts";
export class Leaky extends WorkerEntrypoint {
  call() { return "call"; }
  private helper() { return "reached"; }
  #hidden() { return "hidden"; }
}
function exposed(cls: Function, base: Function) {
  const names = new Set<string>();
  for (let p = cls.prototype; p && p !== base.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p))
    for (const name of Object.getOwnPropertyNames(p)) if (name !== "constructor") names.add(name);
  return [...names].sort();
}
export default {
  async fetch() {
    return Response.json({
      exports: Object.keys(worker).sort(),
      default: Object.keys(worker.default).sort(),
      status: (await worker.default.fetch(new Request("http://video/"))).status,
      VideoService: exposed(worker.VideoService, WorkerEntrypoint),
      VideoObject: exposed(worker.VideoObject, DurableObject),
      Leaky: exposed(Leaky, WorkerEntrypoint),
    });
  },
};
`;

const caller = `export default { async fetch(req, env) {
  const { target, key, byId, name, args } = await req.json();
  if (target === "PROBE") return env.PROBE.fetch("http://probe/");
  const ns = env[target];
  const stub = key === undefined ? ns : byId ? ns.get(ns.idFromName(key)) : ns.getByName(key);
  try { return Response.json({ value: (await stub[name](...args)) ?? null }); }
  catch (error) { return Response.json({ error: String(error) }); }
} };`;

const configuration = `using W = import "/workerd/workerd.capnp";
const config :W.Config = (
  sockets = [(name="http",address="127.0.0.1:0",http=(),service="caller")],
  services = [
    (name="disk",disk=(writable=true)),
    (name="video",worker=(
      compatibilityDate="2026-04-01",
      modules=[(name="video.mjs",esModule=embed "video.mjs")],
      bindings=[(name="ARTIFACTS",durableObjectNamespace="VideoObject"),(name="RENDER",service="render")],
      durableObjectNamespaces=[(className="VideoObject",uniqueKey="surface-video",enableSql=true)],
      durableObjectStorage=(localDisk="disk"))),
    (name="render",worker=(
      compatibilityDate="2026-04-01",
      modules=[(name="render.mjs",esModule="export default { fetch() { return new Response(null, { status: 503 }); } };")])),
    (name="caller",worker=(
      compatibilityDate="2026-04-01",
      modules=[(name="caller.mjs",esModule=embed "caller.mjs")],
      bindings=[(name="PROBE",service="video"),
                (name="VIDEO",service=(name="video",entrypoint="VideoService")),
                (name="LEAKY",service=(name="video",entrypoint="Leaky")),
                (name="ARTIFACTS",durableObjectNamespace=(className="VideoObject",serviceName="video"))]))
  ]
);`;

test("Video's Worker addresses Brain objects by name only", () => {
  const sources = ["src", "worker", "scripts"].flatMap(dir =>
    readdirSync(dir).filter(file => file.endsWith(".ts")).map(file => join(dir, file)));
  for (const file of sources)
    assert.doesNotMatch(readFileSync(file, "utf8"), /\b(idFromString|newUniqueId)\b/, file);
});

test("Video's Worker entrypoints expose exactly their allow-list over workerd", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "video-surface-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await build({
    stdin: { resolveDir: process.cwd(), contents: entry(process.cwd()), loader: "ts" },
    bundle: true, platform: "browser", format: "esm", target: "es2023",
    external: ["cloudflare:workers"], outfile: join(dir, "video.mjs"), logLevel: "silent",
  });
  writeFileSync(join(dir, "caller.mjs"), caller);
  writeFileSync(join(dir, "config.capnp"), configuration);
  const child = spawn(workerd, ["serve", "config.capnp", "-d", `disk=${dir}`, "--control-fd", "3"], {
    cwd: dir, stdio: ["ignore", "ignore", "inherit", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
  });
  const port: number = await Promise.race([
    once(child.stdio[3] as Readable, "data").then(([data]) => JSON.parse(String(data)).port),
    exited.then(() => 0),
  ]);
  assert.ok(port);
  const rpc = async (target: string, name: string, args: unknown[] = [], key?: string, byId = false): Promise<any> =>
    (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify({ target, key, byId, name, args }) })).json();

  const found = await rpc("PROBE", "");
  assert.deepEqual(found.Leaky, ["call", "helper"], "the check sees a TypeScript private method and not a #private one");
  for (const [name, allowed] of Object.entries(ALLOWED))
    assert.deepEqual(found[name], allowed, `${name} exposes only its allow-list; keep helpers as module functions or #private`);
  assert.equal(found.status, 404);

  const actor = { kind: "agent", id: "editor", label: "Timeline agent" };
  const ctx = (artifact: string) => ({ version: 1, issuedAt: Date.now(), organization: "video", canvas: "lab", artifact, role: "editor", actor });
  const created = await rpc("VIDEO", "call", [ctx("surface"), "create", { state: kit.checkpoint(empty()) }]);
  assert.equal(created.value.ok, true, JSON.stringify(created));
  const head = await rpc("VIDEO", "call", [ctx("surface"), "head", {}]);
  assert.equal(head.value.ok, true);
  assert.deepEqual(await rpc("ARTIFACTS", "call", [ctx("surface"), "head", {}], "artifact:surface"), head);
  assert.deepEqual(await rpc("ARTIFACTS", "call", [ctx("surface"), "head", {}], "artifact:surface", true), head);
  assert.equal((await rpc("VIDEO", "call", [ctx("other"), "create", "state"])).value.code, "InvalidRequest");

  for (const [target, key] of [["VIDEO", undefined], ["ARTIFACTS", "artifact:surface"]] as const)
    for (const name of HIDDEN)
      assert.match((await rpc(target, name, [], key)).error ?? "", UNKNOWN, `${target}.${name} is unreachable`);
  assert.deepEqual(await rpc("LEAKY", "helper"), { value: "reached" }, "control: a TypeScript private method is callable");
  assert.match((await rpc("LEAKY", "#hidden")).error, UNKNOWN);
  assert.deepEqual(await rpc("VIDEO", "call", [ctx("surface"), "head", {}]), head);
});
