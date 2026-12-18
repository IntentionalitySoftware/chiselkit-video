import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openNodeBrain } from "@chiselkit/brain/node";
import { video, videoClient } from "../src/brain.ts";
import { ctx, exercise, observeBridge, unwrap } from "./exercise.ts";

const output = resolve(process.argv[2] ?? "proof/brain");
const temp = await mkdtemp(".proof-");
const media = join(temp, "media");
const { bridge, verify } = observeBridge(media);
const options = { directory: join(temp, "brain"), backend: video, executor: bridge };
let brain = openNodeBrain(options);
try {
  const proof = await exercise(videoClient(brain), media, output);
  await brain.close();
  brain = openNodeBrain(options);
  assert.deepEqual(unwrap(await brain.read(ctx())), proof.domain.after);
  assert.deepEqual(unwrap(await brain.jobStatus(ctx(), { key: proof.cut.ticket.key })), proof.cut.ticket);
  const invocations = verify(proof);
  await writeFile(join(output, "node-proof.json"), JSON.stringify({ invocations, ...proof }, null, 2) + "\n");
  console.log("Node/SQLite: replay + reopen verified", proof.domain.edited.tx, proof.cut.ticket.artifactRefs);
} finally {
  await brain.close();
  await rm(temp, { recursive: true, force: true });
}
