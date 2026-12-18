import {
  byId, byTime, bytes, check, collections, duration, editsSchema, graph, limits, sourceTime, VideoError,
  type Clip, type Edit, type ParsedEdit, type Patch, type Timeline,
} from "./model.ts";

export type Violation = { code: "BrokenRef" | "InvalidTrim" | "Overlap" | "Duplicate" | "InvalidTransition" | "InvalidEffect"; id: string };
type Span = { id: string; startMs: number; endMs: number };

export function verifyIntegrity(state: Timeline): Violation[] {
  const issues: Violation[] = [];
  const report = (code: Violation["code"], id: string) => issues.push({ code, id });
  const assets = new Map(state.assets.map(a => [a.id, a]));
  const tracks = new Map(state.tracks.map(t => [t.id, t.kind]));
  const clips = new Map(state.clips.map(c => [c.id, c]));
  const lanes = new Map<string, Span[]>();
  function place(track: string, span: Span) {
    if (!lanes.has(track)) lanes.set(track, []);
    lanes.get(track)!.push(span);
  }
  for (const key of collections) {
    const seen = new Set<string>();
    for (const row of state[key]) {
      if (seen.has(row.id)) report("Duplicate", row.id);
      seen.add(row.id);
    }
  }
  for (const c of state.clips) {
    const source = assets.get(c.source);
    const kind = tracks.get(c.track);
    if (!source || !kind || kind === "caption" || !source.streams.includes(kind)) report("BrokenRef", c.id);
    const endMs = c.startMs + duration(c);
    if (c.outMs <= c.inMs || (source && c.outMs > source.durationMs)
      || !Number.isSafeInteger(endMs) || endMs > limits.timelineMs) report("InvalidTrim", c.id);
    if ((kind !== "video" && c.effects.length) || (kind !== "audio" && c.gain !== 1)
      || new Set(c.effects.map(e => e.id)).size !== c.effects.length) report("InvalidEffect", c.id);
    place(c.track, { id: c.id, startMs: c.startMs, endMs });
  }
  for (const c of state.captions) {
    if (tracks.get(c.track) !== "caption") report("BrokenRef", c.id);
    if (c.endMs <= c.startMs) report("InvalidTrim", c.id);
    place(c.track, c);
  }
  for (const lane of lanes.values()) {
    let end = 0;
    for (const span of lane.sort((a, b) => a.startMs - b.startMs || byId(a, b))) {
      if (span.startMs < end) report("Overlap", span.id);
      end = Math.max(end, span.endMs);
    }
  }
  const outgoing = new Set<string>();
  for (const t of state.transitions) {
    const a = clips.get(t.from);
    const b = clips.get(t.to);
    if (!a || !b) report("BrokenRef", t.id);
    else if (a.track !== b.track || tracks.get(a.track) !== "video"
      || a.startMs + duration(a) !== b.startMs || outgoing.has(a.id)
      || t.durationMs > Math.min(duration(a), duration(b))) report("InvalidTransition", t.id);
    outgoing.add(t.from);
  }
  return issues;
}

function invalid(message: string): never {
  throw new VideoError("InvalidEdit", message);
}

export function normalize(input: unknown): Timeline {
  const state = check(graph, input);
  for (const key of collections) state[key].sort(byId);
  for (const a of state.assets) {
    a.streams.sort();
    if (new Set(a.streams).size !== a.streams.length) invalid("Duplicate stream");
  }
  if (bytes(state) > limits.graphBytes) throw new VideoError("VideoTooLarge", "Timeline exceeds byte limit");
  const first = verifyIntegrity(state)[0];
  if (first) invalid(`${first.code}: ${first.id}`);
  return state;
}

function findClip(state: Timeline, id: string): Clip {
  return state.clips.find(c => c.id === id) ?? invalid(`Unknown clip: ${id}`);
}

function mutate(state: Timeline, edit: ParsedEdit) {
  switch (edit.op) {
    case "addAsset": state.assets.push(edit.asset); break;
    case "addTrack": state.tracks.push(edit.track); break;
    case "addClip": state.clips.push(edit.clip); break;
    case "addCaption": state.captions.push(edit.caption); break;
    case "addTransition": state.transitions.push(edit.transition); break;
    case "removeTransition":
      state.transitions = state.transitions.filter(t => t.id !== edit.id);
      break;
    case "trim": {
      const c = findClip(state, edit.id);
      c.inMs = edit.inMs;
      c.outMs = edit.outMs;
      break;
    }
    case "moveClip": {
      const c = findClip(state, edit.id);
      c.startMs = edit.startMs;
      if (edit.track) {
        const kind = (id: string) => state.tracks.find(t => t.id === id)?.kind;
        if (kind(c.track) !== kind(edit.track)) invalid("Cannot change clip kind");
        c.track = edit.track;
      }
      break;
    }
    case "split": {
      const c = findClip(state, edit.id);
      const point = sourceTime(c, edit.atMs);
      if (!Number.isSafeInteger(point) || point <= c.inMs || point >= c.outMs) invalid("Invalid split point");
      state.clips.push({ ...c, id: edit.rightId, startMs: edit.atMs, inMs: point, effects: [...c.effects] });
      c.outMs = point;
      for (const t of state.transitions) if (t.from === c.id) t.from = edit.rightId;
      break;
    }
    case "rippleDelete": {
      const c = findClip(state, edit.id);
      state.clips.splice(state.clips.indexOf(c), 1);
      for (const other of state.clips) {
        if (other.track === c.track && other.startMs > c.startMs) other.startMs -= duration(c);
      }
      state.transitions = state.transitions.filter(t => t.from !== c.id && t.to !== c.id);
      break;
    }
    case "setEffect": {
      const { effects } = findClip(state, edit.id);
      const index = effects.findIndex(e => e.id === edit.effect.id);
      if (index < 0) effects.push(edit.effect);
      else effects[index] = edit.effect;
      break;
    }
    case "removeEffect": {
      const c = findClip(state, edit.id);
      c.effects = c.effects.filter(e => e.id !== edit.effectId);
      break;
    }
    case "patch":
      for (const key of collections) {
        const put = edit.patch.put[key];
        const replaced = new Set([...edit.patch.remove[key], ...put.map(item => item.id)]);
        Object.assign(state, { [key]: [...state[key].filter(item => !replaced.has(item.id)), ...put] });
      }
      break;
  }
}

export function delta(before: Timeline, after: Timeline): Patch {
  const put = graph.parse(after);
  const remove: Patch["remove"] = { assets: [], tracks: [], clips: [], captions: [], transitions: [] };
  const old = graph.parse(before);
  for (const key of collections) {
    const rows = new Map(old[key].map(item => [item.id, JSON.stringify(item)]));
    const changed = put[key].filter(item => {
      const prior = rows.get(item.id);
      rows.delete(item.id);
      return prior !== JSON.stringify(item);
    });
    Object.assign(put, { [key]: changed });
    remove[key] = [...rows.keys()];
  }
  return { put, remove };
}

export function apply(state: Timeline, edits: unknown): Timeline {
  const next = graph.parse(state);
  for (const edit of check(editsSchema, edits)) mutate(next, edit);
  return normalize(next);
}

export function changes(before: Timeline, after: Timeline) {
  return { patch: delta(before, after), previous: [{ op: "patch", patch: delta(after, before) }] satisfies Edit[] };
}

export type Description = {
  truncated: boolean;
  counts?: Record<string, number>;
  tracks?: Timeline["tracks"];
  clips?: Pick<Clip, "id" | "track" | "source" | "inMs" | "outMs" | "startMs" | "speed">[];
} | Record<string, never>;

export function describe(state: Timeline, budget: number): Description {
  if (!Number.isInteger(budget) || budget < 2) invalid("Budget must fit a JSON object");
  const max = Math.min(budget, limits.describeBytes);
  const counts = Object.fromEntries(collections.map(k => [k, state[k].length]));
  const summary = {
    counts, tracks: state.tracks, truncated: true,
    clips: [] as Pick<Clip, "id" | "track" | "source" | "inMs" | "outMs" | "startMs" | "speed">[],
  };
  if (bytes(summary) > max) {
    if (bytes({ counts, truncated: true }) <= max) return { counts, truncated: true };
    return max >= bytes({ truncated: true }) ? { truncated: true } : {};
  }
  let size = bytes(summary);
  for (const { id, track, source, inMs, outMs, startMs, speed } of [...state.clips].sort(byTime)) {
    const row = { id, track, source, inMs, outMs, startMs, speed };
    size += bytes(row) + Number(summary.clips.length > 0);
    if (size > max) return summary;
    summary.clips.push(row);
  }
  if (size < max) summary.truncated = false;
  return summary;
}
