// Staged practice evaluator for the searches. Every design flies one practice throw, and only
// promising ones fly the rest. The launches vary speed and angle inside the track's range, never
// repeat a final launch and use no folding errors. Scores are not comparable with the judge's
// development scores, and the final score still comes from judgeSubmission.
import fs from "node:fs";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { paper } from "../sim/paper.js";
import { fly } from "#flight"; // Rust if built. See bench/rust.
import { SIM_VERSION, TRACKS, normalizeScore, stockFor } from "./judge.js";
import { compileSubmission } from "./schema.js";

// [speed, angle] as fractions of the track's range, and wind as a fraction of its strongest wind.
const PRACTICE = [[0.5, 0.5, 0.5], [0.25, 0.25, -1], [0.75, 0.75, 1], [0.25, 0.75, 0], [0.75, 0.25, -0.5]];

export function practiceThrows(track) {
  const range = (key) => {
    const values = track.throws.map((t) => t[key]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [slow, fast] = range("speed"), [low, high] = range("angle");
  const gust = Math.max(...track.throws.map((t) => Math.abs(t.wind)));
  return PRACTICE.map(([s, a, w]) => ({ speed: slow + s * (fast - slow), angle: low + a * (high - low), wind: w * gust }));
}

// The track metric for one throw, flown as judge.js flies it. Passing the same entry again reuses
// its wing-lift lattice.
export function flyThrow(entry, track, th) {
  const sheet = paper(entry, { ...track.options, payload: track.payload });
  const flight = fly(sheet.b, { ceilingM: track.ceilingM, ...track.flight, ...th, sheet, dt: 0.001 });
  const end = flight.at(-1), dist = Math.max(0, end.pos[0]);
  if (track.metric === "dur") return end.t;
  return track.driftPenalty ? Math.max(0, dist - track.driftPenalty * Math.abs(end.pos[1])) : dist;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

// A design whose first throw scores below `cut` is dropped and keeps half that score, so it ranks
// under designs that flew every throw. Solver failures score zero.
export function evaluate(design, tracks, cut = 0) {
  const t0 = performance.now();
  let throws = 0;
  try {
    const compiled = compileSubmission(design, { microns: stockFor(tracks) });
    if (!compiled.ok) return { score: 0, first: 0, throws, error: compiled.error, ms: performance.now() - t0 };
    const list = tracks.map((id) => ({ track: TRACKS[id], launches: practiceThrows(TRACKS[id]), values: [] }));
    const flyNext = (t) => { throws++; t.values.push(flyThrow(compiled.entry, t.track, t.launches[t.values.length])); };
    const score = () => mean(list.map((t) => normalizeScore(mean(t.values), t.track.dartRef, t.track.champRef)));
    list.forEach(flyNext);
    const first = score();
    if (first < cut) return { score: first / 2, first, throws, ms: performance.now() - t0 };
    for (const t of list) while (t.values.length < t.launches.length) flyNext(t);
    return { score: score(), first, throws, ms: performance.now() - t0 };
  } catch (error) {
    return { score: 0, first: 0, throws, error: error.message, ms: performance.now() - t0 };
  }
}

// A pool for evolve(). `keep` is the share of a batch expected to fly every throw: the bar is set
// from the previous batch's first throws, so the first batch flies everything. With `saveFile`,
// each batch is appended as it finishes. Rerunning the same search reads those results back instead
// of flying them again, so it resumes where it stopped.
export function createStagedPool({ tracks, workers = 0, keep = 1 / 3, saveFile }) {
  const header = JSON.stringify({ sim: SIM_VERSION, tracks, keep, practice: PRACTICE });
  const saved = new Map();
  if (saveFile && fs.existsSync(saveFile)) {
    const [first, ...lines] = fs.readFileSync(saveFile, "utf8").split("\n");
    if (first !== header) throw Error(`${saveFile} was saved with different settings`);
    for (const line of lines) {
      try { const { key, result } = JSON.parse(line); saved.set(key, result); } catch { /* cut off by a crash */ }
    }
    // Rewrite without any cut-off line, so later appends start on a clean one.
    fs.writeFileSync(saveFile, [header, ...[...saved].map(([key, result]) => JSON.stringify({ key, result })), ""].join("\n"));
  } else if (saveFile) {
    fs.mkdirSync(path.dirname(path.resolve(saveFile)), { recursive: true });
    fs.writeFileSync(saveFile, `${header}\n`);
  }
  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url), { workerData: { practiceTracks: tracks } }));
  const run = (jobs) => !pool.length ? jobs.map((j) => evaluate(j.design, tracks, j.cut)) : new Promise((resolve, reject) => {
    const out = [];
    let next = 0, left = jobs.length;
    if (!left) return resolve(out);
    const send = (w) => { if (next < jobs.length) { w.job = next; w.postMessage(jobs[next++]); } };
    for (const w of pool) {
      w.removeAllListeners();
      w.on("error", reject);
      w.on("message", (r) => { out[w.job] = r; if (--left === 0) resolve(out); else send(w); });
      send(w);
    }
  });
  let cut = 0;
  const stats = { designs: 0, throws: 0, resumed: 0 };
  return {
    stats,
    async map(designs) {
      const keys = designs.map((d) => JSON.stringify(d));
      const todo = keys.flatMap((key, i) => saved.has(key) ? [] : [i]);
      const flown = await run(todo.map((i) => ({ design: designs[i], cut })));
      todo.forEach((i, k) => saved.set(keys[i], flown[k]));
      if (saveFile && todo.length) fs.appendFileSync(saveFile, todo.map((i) => `${JSON.stringify({ key: keys[i], result: saved.get(keys[i]) })}\n`).join(""));
      const results = keys.map((key) => saved.get(key));
      const firsts = results.map((r) => r.first).sort((a, b) => b - a);
      if (firsts.length) cut = firsts[Math.max(0, Math.ceil(firsts.length * keep) - 1)];
      stats.designs += results.length;
      stats.throws += results.reduce((s, r) => s + r.throws, 0);
      stats.resumed += designs.length - todo.length;
      return results;
    },
    close: () => Promise.all(pool.map((w) => w.terminate())),
  };
}

if (!isMainThread && workerData?.practiceTracks)
  parentPort.on("message", ({ design, cut }) => parentPort.postMessage(evaluate(design, workerData.practiceTracks, cut)));
