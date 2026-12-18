import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Edit, Inputs, Timeline } from "../src/index.ts";
import { createHash } from "node:crypto";

export async function isolatedConsumer(
  scratch: string, initial: Timeline, edits: Edit[], rejectedEdits: Edit[], inputs: Inputs,
) {
  const cwd = join(scratch, "consumer");
  await cp("consumer", cwd, { recursive: true });
  const env = { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" };
  const [packed] = JSON.parse(execFileSync("npm", [
    "pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", scratch,
  ], { encoding: "utf8", env }));
  const files: string[] = packed.files.map((f: { path: string }) => f.path);
  assert.ok(files.every(path => /^(LICENSE|README\.md|package\.json|dist\/(index|model|render|timeline)\.(d\.ts|js))$/.test(path)));
  const [zod] = JSON.parse(execFileSync("npm", [
    "pack", "./node_modules/zod", "--offline", "--ignore-scripts", "--json", "--pack-destination", scratch,
  ], { encoding: "utf8", env }));
  await writeFile(join(cwd, "package.json"), JSON.stringify({ private: true, type: "module" }));
  execFileSync("npm", [
    "install", "--ignore-scripts", "--omit=dev", "--offline", "--no-audit", "--no-fund",
    join(scratch, packed.filename), join(scratch, zod.filename),
  ], { cwd, env });
  const installed = Object.keys(JSON.parse(await readFile(join(cwd, "package-lock.json"), "utf8")).packages)
    .filter(Boolean).sort();
  assert.deepEqual(installed, ["node_modules/@chiselkit/video", "node_modules/zod"]);
  const checked = execFileSync(resolve("node_modules/.bin/tsc"), ["-p", ".", "--listFiles"],
    { cwd, env, encoding: "utf8" }).trim().split("\n");
  assert.ok(checked.some(file => file.endsWith("/@chiselkit/video/dist/index.d.ts")));
  const allowed = /\/(typescript\/lib\/lib\.[^/]+\.d\.ts|@chiselkit\/video\/dist\/[^/]+\.d\.ts|zod\/.+\.d\.c?ts|standalone\.mts)$/;
  assert.deepEqual(checked.filter(file => !allowed.test(file)), []);
  const result = JSON.parse(execFileSync(process.execPath, ["--no-global-search-paths", "run.mjs"], {
    cwd, env, input: JSON.stringify({ initial, edits, rejectedEdits, inputs }), encoding: "utf8",
  }));
  assert.deepEqual(result.initial, initial);
  assert.equal(result.result.ok, true);
  assert.deepEqual(result.replayed, result.result.value.state);
  assert.deepEqual(result.restored, result.result.value.state);
  assert.deepEqual(result.undone, initial);
  assert.equal(result.rejected.code, "InvalidEdit");
  const packageSha256 = createHash("sha256").update(await readFile(join(scratch, packed.filename))).digest("hex");
  return { result, isolation: { files, installed, absent: result.absent, checkedFiles: checked.length,
    typecheck: "strict, no ambient types, ES2023, skipLibCheck=false", packageSha256 } };
}
