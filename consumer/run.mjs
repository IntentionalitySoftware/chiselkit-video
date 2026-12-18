import { readFileSync } from "node:fs";
import { run } from "./standalone.mjs";

const absent = ["@chiselkit/brain", "miniflare", "workerd", "@cloudflare/workers-types", "@types/node"];
for (const name of absent) {
  try {
    import.meta.resolve(name);
    throw new Error(`Unexpected dependency: ${name}`);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  }
}
const { initial, edits, rejectedEdits, inputs } = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify({ absent, ...run(initial, edits, rejectedEdits, inputs) }));
