import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pin = JSON.parse(readFileSync("brain-pin.json", "utf8"));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

test("optional Brain resolves to the clean pinned checkout and stays out of the Kit manifest", () => {
  const entries = ["", "/node", "/cloudflare"].map(sub => fileURLToPath(import.meta.resolve(pin.package + sub)));
  const linked = dirname(dirname(entries[0]!));
  assert.equal(realpathSync(linked), realpathSync(resolve(pin.checkout)));
  assert.deepEqual(entries.map(file => realpathSync(file)),
    ["index.ts", "node.ts", "cloudflare.ts"].map(file => realpathSync(resolve(pin.checkout, "src", file))));
  assert.equal(git(linked, "rev-parse", "HEAD"), pin.revision);
  assert.equal(git(linked, "status", "--porcelain", "--untracked-files=all"), "");
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])
    assert.ok(!(pin.package in (manifest[field] ?? {})), field);
  assert.deepEqual(Object.keys(manifest.dependencies), ["zod"]);
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.deepEqual(Object.keys(lock.packages).filter(key => key.includes(pin.package)), []);
});
