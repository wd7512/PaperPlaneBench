// Genetic search over fold sequences and shaping, scored by the development evaluator.
// Usage: node bench/genetic.mjs [--tracks all|core|a,b] [--population 48] [--generations 20] [--seed 1]
//          [--strategy genetic|random] [--workers 4] [--starters pack.json|none] [--out runs/genetic] [--profile]
//          [--staged] [--save runs/genetic/name.jsonl]
// Uses far more flights than the five-proposal model arms, so report it separately from them.
// Only the best development design gets the final launch set, once. --profile runs on one thread
// and prints where the CPU time goes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Session } from "node:inspector/promises";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { rng } from "../sim/sheet.js";
import { judgeSubmission, stockFor } from "./judge.js";
import { compileSubmission } from "./schema.js";
import { designParams, examplePlane, toDesign } from "./search.mjs";
import { loadStarters } from "./env/starters.mjs";
import { parseTracks } from "./mcp-server.mjs";
import { createStagedPool } from "./practice.mjs";

const file = fileURLToPath(import.meta.url);

// Numeric genes per fold type: [min, max]. Creases are mirrored and folded flat.
const FOLDS = {
  nose_corner: { depth_mm: [40, 160], inset_mm: [0, 25] },
  nose_tuck: { fraction: [0.05, 0.5] },
  wing_sweep: { tail_x_mm: [15, 100], nose_x_mm: [0, 20] },
  crease: { x1: [0, 60], y1: [-148, 60], x2: [20, 105], y2: [-120, 148] },
};
const KEEL = { height_mm: [12, 45], nose_frac: [0, 1], dihedral_deg: [-10, 30] };
const WINGLET = { span_pct: [0.5, 0.95], angle_deg: [-90, 90] };
const SHAPING = { camber: [-3, 5], reflex: [-2, 6], washout_deg: [-8, 8] };
const MAX_FLAT = 5;
const MAX_TRIES = 200;

const round = (x) => Math.round(x * 1000) / 1000;
const clip = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x));
const pick = (random, list) => list[Math.floor(random() * list.length)];
const gaussian = (random) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

const sampleGenes = (random, ranges) => Object.fromEntries(Object.entries(ranges).map(([k, [lo, hi]]) => [k, lo + random() * (hi - lo)]));
const sampleFold = (random) => {
  const type = pick(random, Object.keys(FOLDS));
  return { type, ...sampleGenes(random, FOLDS[type]) };
};
export function sampleGenome(random) {
  return {
    flat: Array.from({ length: 1 + Math.floor(random() * 4) }, () => sampleFold(random)),
    keel: sampleGenes(random, KEEL),
    winglet: random() < 0.5 ? sampleGenes(random, WINGLET) : null,
    shaping: sampleGenes(random, SHAPING), sealed: random() < 0.5,
  };
}

export function express(g, name = "genetic") {
  const folds = g.flat.map(({ type, ...v }) => type === "crease"
    ? { type, from_mm: [round(v.x1), round(v.y1)], to_mm: [round(v.x2), round(v.y2)], angle_deg: 180, mirror: true, side: "outer" }
    : { type, ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])), angle_deg: 180 });
  const height = round(g.keel.height_mm);
  folds.push({ type: "keel", height_mm: height, nose_height_mm: Math.min(height, round(height * g.keel.nose_frac)), dihedral_deg: round(g.keel.dihedral_deg) });
  if (g.winglet) folds.push({ type: "winglet", span_pct: round(g.winglet.span_pct), angle_deg: round(g.winglet.angle_deg) || 1 });
  return { name, landscape: false, folds,
    shaping: { ...Object.fromEntries(Object.entries(g.shaping).map(([k, x]) => [k, round(x)])), sealed: g.sealed } };
}

const jitter = (random, genes, ranges, rate) => {
  for (const [k, r] of Object.entries(ranges))
    if (random() < rate) genes[k] = clip(genes[k] + gaussian(random) * (random() < 0.2 ? 0.25 : 0.06) * (r[1] - r[0]), r);
};
export function mutate(parent, random) {
  const g = structuredClone(parent);
  for (const f of g.flat) jitter(random, f, FOLDS[f.type], 0.35);
  jitter(random, g.keel, KEEL, 0.35);
  if (g.winglet) jitter(random, g.winglet, WINGLET, 0.35);
  jitter(random, g.shaping, SHAPING, 0.35);
  // Structural changes: add, drop, replace or swap a flat fold, and toggle the parts that are on or off.
  const at = Math.floor(random() * g.flat.length), roll = random();
  if (roll < 0.08 && g.flat.length < MAX_FLAT) g.flat.splice(Math.floor(random() * (g.flat.length + 1)), 0, sampleFold(random));
  else if (roll < 0.14 && g.flat.length > 1) g.flat.splice(at, 1);
  else if (roll < 0.2) g.flat[at] = sampleFold(random);
  else if (roll < 0.24 && at > 0) [g.flat[at - 1], g.flat[at]] = [g.flat[at], g.flat[at - 1]];
  if (random() < 0.05) g.winglet = g.winglet ? null : sampleGenes(random, WINGLET);
  if (random() < 0.05) g.sealed = !g.sealed;
  return g;
}

// Splice the fold sequences at one point. Blend or inherit the remaining numbers.
export function crossover(a, b, random) {
  const mix = (x, y) => Object.fromEntries(Object.keys(x).map((k) => {
    const t = random();
    return [k, t < 0.35 ? x[k] : t < 0.7 ? y[k] : (x[k] + y[k]) / 2];
  }));
  const flat = [...a.flat.slice(0, Math.ceil(random() * a.flat.length)), ...b.flat.slice(Math.ceil(random() * b.flat.length))].slice(0, MAX_FLAT);
  const winglet = a.winglet && b.winglet ? mix(a.winglet, b.winglet) : (random() < 0.5 ? a : b).winglet;
  return structuredClone({ flat, keel: mix(a.keel, b.keel), winglet, shaping: mix(a.shaping, b.shaping), sealed: (random() < 0.5 ? a : b).sealed });
}

// The genome of a design from the search space of search.mjs.
export function genomeOf(design) {
  const { folds, shaping } = toDesign(designParams(design), "starter");
  const genes = (f, ranges) => Object.fromEntries(Object.keys(ranges).map((k) => [k, f[k] ?? 0]));
  const keel = folds.find((f) => f.type === "keel"), winglet = folds.find((f) => f.type === "winglet");
  return {
    flat: folds.filter((f) => FOLDS[f.type]).map((f) => ({ type: f.type, ...genes(f, FOLDS[f.type]) })),
    keel: { height_mm: keel.height_mm, nose_frac: keel.nose_height_mm / keel.height_mm, dihedral_deg: keel.dihedral_deg },
    winglet: winglet ? genes(winglet, WINGLET) : null,
    shaping: genes(shaping, SHAPING), sealed: shaping.sealed,
  };
}

export const exampleGenome = () => genomeOf(examplePlane());

// Development score of one design. Solver failures score zero instead of ending the search.
function score(design, tracks) {
  const t0 = performance.now();
  try {
    const r = judgeSubmission(design, { tracks, quick: true });
    return { score: r.compositeScore, ms: performance.now() - t0 };
  } catch (error) {
    return { score: 0, error: error.message, ms: performance.now() - t0 };
  }
}

export function createPool(size, tracks) {
  if (size < 1) return { map: async (designs) => designs.map((d) => score(d, tracks)), close: async () => {} };
  const workers = Array.from({ length: size }, () => new Worker(file, { workerData: { tracks } }));
  return {
    // Results keep the input order, so a run does not depend on the number of workers.
    map: (designs) => new Promise((resolve, reject) => {
      const out = [];
      let next = 0, left = designs.length;
      if (!left) return resolve(out);
      const send = (w) => { if (next < designs.length) { const i = next++; w.job = i; w.postMessage(designs[i]); } };
      for (const w of workers) {
        w.removeAllListeners();
        w.on("error", reject);
        w.on("message", (r) => { out[w.job] = r; if (--left === 0) resolve(out); else send(w); });
        send(w);
      }
    }),
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

// The winner and everything it descends from, oldest first.
function ancestry(winner) {
  const found = new Map(), queue = [winner];
  for (const p of queue) if (!found.has(p.id)) { found.set(p.id, p); queue.push(...p.parents); }
  return [...found.values()].sort((a, b) => a.id - b.id)
    .map(({ id, generation, score, parents, design }) => ({ id, generation, score, parents: parents.map((p) => p.id), design }));
}

export async function evolve({ tracks, population = 48, generations = 20, seed = 1, strategy = "genetic", workers = 0, starters = [], log = () => {}, pool: external }) {
  if (![population, generations].every((n) => Number.isSafeInteger(n) && n > 0) || population < 4 || !Number.isSafeInteger(seed) || !["genetic", "random"].includes(strategy))
    throw Error("Invalid search settings");
  const random = rng(seed), microns = stockFor(tracks), seen = new Set(), history = [];
  const seconds = { breed: 0, evaluate: 0, final: 0 };
  let rejected = 0, evaluations = 0, flightMs = 0, errors = 0;
  // Draw until a design is new and passes the validator. Validity checks do not count as evaluations.
  const propose = (make) => {
    for (let i = 0; ; i++) {
      const { genome, parents = [] } = i < MAX_TRIES ? make() : { genome: sampleGenome(random) };
      const design = express(genome), key = JSON.stringify(design);
      if (!seen.has(key) && compileSubmission(design, { microns }).ok) { seen.add(key); return { id: seen.size, parents, genome, design }; }
      rejected++;
    }
  };
  if (starters.length > population) throw Error("The starter pack is larger than the population");
  // Starters join the first generation as they are. The rest of it is random.
  const given = starters.map((plane) => {
    const genome = genomeOf(plane), design = express(genome);
    if (!compileSubmission(design, { microns }).ok) throw Error(`Starter ${plane.name} is not valid for these tracks`);
    seen.add(JSON.stringify(design));
    return { id: seen.size, parents: [], genome, design };
  });
  const pool = external ?? createPool(workers, tracks);
  let people = [];
  try {
    for (let gen = 1; gen <= generations; gen++) {
      const t0 = performance.now();
      const elite = strategy === "genetic" && gen > 1 ? people.slice(0, Math.max(2, Math.round(population / 12))) : [];
      const select = () => people[Math.min(...Array.from({ length: 3 }, () => Math.floor(random() * people.length)))]; // sorted, so lowest index wins
      const breed = () => {
        const parents = random() < 0.6 ? [select(), select()] : [select()];
        const base = parents.length === 2 ? crossover(parents[0].genome, parents[1].genome, random) : parents[0].genome;
        return { genome: mutate(base, random), parents };
      };
      const children = gen === 1 ? [...given] : [];
      while (children.length < population - elite.length) {
        const fresh = !elite.length || random() < 0.08;
        children.push(propose(fresh ? () => ({ genome: sampleGenome(random) }) : breed));
      }
      const t1 = performance.now();
      const results = await pool.map(children.map((c) => c.design));
      const t2 = performance.now();
      results.forEach((r, i) => { children[i].score = r.score; children[i].generation = gen; flightMs += r.ms; if (r.error) errors++; });
      evaluations += children.length;
      seconds.breed += (t1 - t0) / 1000;
      seconds.evaluate += (t2 - t1) / 1000;
      const best = people[0];
      people = [...elite, ...children].sort((a, b) => b.score - a.score);
      if (strategy === "random" && best && best.score >= people[0].score) people = [best, ...people].slice(0, population);
      history.push({ generation: gen, evaluations, best: people[0].score, mean: +(children.reduce((s, c) => s + c.score, 0) / children.length).toFixed(1), scores: children.map((c) => c.score), folds: people[0].genome.flat.map((f) => f.type) });
      log(history.at(-1));
    }
  } finally {
    await pool.close();
  }
  const t3 = performance.now();
  const final = judgeSubmission(people[0].design, { tracks });
  seconds.final = (performance.now() - t3) / 1000;
  return { config: { tracks, population, generations, seed, strategy, starters: starters.map((s) => s.name) }, evaluations, rejected, errors, devScore: people[0].score,
    finalScore: final.compositeScore, trackScores: Object.fromEntries(Object.entries(final.tracks).map(([k, v]) => [k, v.score])),
    design: people[0].design, ancestry: ancestry(people[0]), timing: { workers, seconds, evaluationMs: flightMs / evaluations }, history };
}

// Self time per source file and function from the V8 sampling profiler.
export function summarizeProfile({ nodes, samples, timeDeltas }) {
  const byId = new Map(nodes.map((n) => [n.id, n])), files = {}, functions = {};
  let total = 0;
  samples.forEach((id, i) => {
    const { functionName, url, lineNumber } = byId.get(id).callFrame, us = timeDeltas[i];
    if (functionName === "(idle)") return;
    const name = url.startsWith("file:") ? path.basename(url) : functionName === "(garbage collector)" ? "garbage collection" : "node internals";
    total += us;
    files[name] = (files[name] ?? 0) + us;
    const key = url.startsWith("file:") ? `${name}:${lineNumber + 1} ${functionName || "(anonymous)"}` : name;
    functions[key] = (functions[key] ?? 0) + us;
  });
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, us]) => ({ name, percent: +((us / total) * 100).toFixed(1) }));
  return { totalSec: +(total / 1e6).toFixed(1), files: top(files, 12), functions: top(functions, 15) };
}

async function main() {
  const string = { type: "string" }, flag = { type: "boolean" };
  const { values: v } = parseArgs({ options: { tracks: string, population: string, generations: string, seed: string, strategy: string,
    workers: string, out: string, starters: string, profile: flag, staged: flag, save: string } });
  const options = { tracks: parseTracks(v.tracks), population: Number(v.population ?? 48), generations: Number(v.generations ?? 20), seed: Number(v.seed ?? 1),
    strategy: v.strategy, workers: v.profile ? 0 : Number(v.workers ?? os.availableParallelism()), starters: loadStarters(v.starters),
    log: (h) => console.log(`gen ${h.generation}  evals ${h.evaluations}  best ${h.best}  mean ${h.mean}  ${h.folds.join(" > ")}`) };
  // --staged varies the practice launches and drops poor designs early; --save makes it resumable.
  if (v.save && !v.staged) throw Error("--save needs --staged");
  if (v.staged) options.pool = createStagedPool({ tracks: options.tracks, workers: options.workers, saveFile: v.save });
  let session;
  if (v.profile) {
    session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
  }
  const result = await evolve(options);
  if (options.pool) result.practice = { staged: true, ...options.pool.stats };
  if (session) {
    result.profile = summarizeProfile((await session.post("Profiler.stop")).profile);
    console.table(result.profile.files);
    console.table(result.profile.functions);
  }
  const folder = path.resolve(v.out ?? path.join(path.dirname(file), "../runs/genetic"));
  fs.mkdirSync(folder, { recursive: true });
  const saved = path.join(folder, `${result.config.strategy}-${result.config.seed}-${randomUUID().slice(0, 8)}.json`);
  fs.writeFileSync(saved, JSON.stringify(result, null, 2));
  const { seconds: s } = result.timing;
  console.log(`dev ${result.devScore}  final ${result.finalScore}  evaluations ${result.evaluations}  rejected ${result.rejected}  errors ${result.errors}`);
  console.log(`wall: breeding ${s.breed.toFixed(1)}s, flights ${s.evaluate.toFixed(1)}s, final scoring ${s.final.toFixed(1)}s; ${result.timing.evaluationMs.toFixed(0)} ms per evaluation`);
  console.log("Saved", saved);
}

if (!isMainThread && workerData?.tracks) parentPort.on("message", (design) => parentPort.postMessage(score(design, workerData.tracks)));
else if (process.argv[1] === file) await main();
