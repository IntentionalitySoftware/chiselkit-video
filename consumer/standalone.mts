import { kit, planRender, type Applied, type Edit, type Inputs, type Outcome, type Timeline } from "@chiselkit/video";

export function run(initial: Timeline, edits: Edit[], rejectedEdits: Edit[], inputs: Inputs) {
  const snapshot = kit.checkpoint(initial);
  const state = kit.restore(JSON.parse(JSON.stringify(snapshot)));
  const result: Outcome<Applied> = kit.apply(state, edits, inputs);
  if (!result.ok) throw new Error(result.code);
  const { state: edited, changes, previous } = result.value;
  const replay = kit.apply(state, changes, inputs);
  const undo = kit.apply(edited, previous, inputs);
  const restored = kit.restore(JSON.parse(JSON.stringify(kit.checkpoint(edited))));
  const render = planRender(restored, { mode: "cut" });
  if (!replay.ok || !undo.ok || !render.ok) throw new Error("Standalone round trip failed");
  const rejected = kit.apply(restored, rejectedEdits, inputs);
  return {
    initial: state, result, replayed: replay.value.state, undone: undo.value.state, restored,
    render: render.value, rejected,
  };
}
