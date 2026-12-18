import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "../src/local.ts";

const original = "proof";
const current = join(original, "brain");
const comparisons = [];
for (const host of ["node", "workerd"]) {
  const name = `${host}-proof.json`;
  const prior = await readFile(join(original, name));
  const before = JSON.parse(prior.toString());
  const after = JSON.parse(await readFile(join(current, name), "utf8"));
  assert.deepEqual(after.domain, before.domain);
  const outputs = [];
  for (const key of ["baseline", "poster", "cut"]) {
    const expected = before[key].ticket.output;
    const oldJob = before[key].ticket;
    const newJob = after[key].ticket;
    assert.notEqual(oldJob.key, newJob.key);
    assert.notEqual(oldJob.planHash, newJob.planHash);
    assert.equal(oldJob.backendVersion, newJob.backendVersion);
    const { tx, digest, inputs, ...semantic } = before[key].plan;
    assert.deepEqual(after[key].plan, { ...semantic, pinnedRevision: { tx, digest }, inputRefs: inputs,
      capabilities: { hardware: "cpu", runtime: "deckard-ffmpeg" } });
    assert.deepEqual(after[key].ticket.artifactRefs, [expected]);
    assert.deepEqual(after[key].independentRerender, expected);
    assert.deepEqual(after[key].nativeFiltergraph, before[key].nativeFiltergraph);
    outputs.push({ key, oldJobKey: oldJob.key, executorJobKey: newJob.key,
      expected, rerender: after[key].independentRerender });
  }
  comparisons.push({
    host, originalProofSha256: sha256(prior), identicalDomain: true, tx: after.domain.edited.tx,
    digest: after.domain.edited.digest, identicalChangeSetAndUndo: true, outputs,
  });
}
for (const name of ["before.png", "edited.png", "edited.mp4"]) {
  assert.deepEqual(await readFile(join(original, name)), await readFile(join(current, name)));
}
await writeFile(join(current, "comparison.json"), JSON.stringify(comparisons, null, 2) + "\n");
console.log("Both hosts using JobExecutor match the original domain, changes, undo, native filtergraphs and media bytes.");
