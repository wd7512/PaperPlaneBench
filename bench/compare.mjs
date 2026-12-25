// The full comparison of search methods: every method, task and seed gets the same practice budget.
// Each run saves one JSON file, and a rerun skips the files already there, so it resumes.
//   node bench/compare.mjs --out runs/compare
//   node bench/compare.mjs --report --out runs/compare
// Every method is given the same starter pack. --starters pack.json|none changes it.
// --budget is in flown designs. genetic-staged spends the same number of practice throws instead,
// so it flies a different number of designs. Final scores are taken at each checkpoint.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { ALL_TRACKS, TRACKS, judgeSubmission, launchGrid } from "./judge.js";
import { computeSimHash } from "./runner.js";
import { createEnv } from "./env/env.mjs";
import { GENETIC, POLICIES } from "./env/policies.mjs";
import { evolve } from "./genetic.mjs";
import { loadStarters, starterPack } from "./env/starters.mjs";
import { createStagedPool } from "./practice.mjs";

const file = fileURLToPath(import.meta.url);
export const METHODS = [...Object.keys(POLICIES), "genetic-staged"];
// The first is the starter pack alone, at the usual budget.
export const CHECKPOINTS = [0.001, 0.1, 0.25, 0.5, 1];

// The staged genetic search, stopped once it has used `limit` practice throws.
async function staged({ tracks, limit, seed, history, starters }) {
  const inner = createStagedPool({ tracks });
  const started = Date.now();
  let throws = 0, best = null, designs = 0;
  const pool = {
    map: async (batch) => {
      const out = [];
      // The first-throw bar is set per batch, so a generation is flown whole and then cut off.
      let seconds = (Date.now() - started) / 1000;
      const results = throws < limit ? await inner.map(batch) : [];
      batch.forEach((design, i) => {
        if (throws >= limit) return out.push({ score: 0, ms: 0 });
        throws += results[i].throws;
        designs++;
        seconds += results[i].ms / 1000;
        if (!best || results[i].score > best.score) best = { score: results[i].score, plane: design };
        history.push({ throws, seconds, best: best.score, plane: best.plane });
        out.push(results[i]);
      });
      return out;
    },
    close: inner.close,
  };
  // More generations than the budget can fill. Once it is spent nothing else flies.
  const generations = Math.ceil(limit / (GENETIC.population / 2));
  await evolve({ tracks, population: GENETIC.population, generations, seed, pool, starters });
  return { designs, throws };
}

export async function runOne({ method, tracks, budget, seed, starters = loadStarters() }) {
  const perDesign = tracks.reduce((n, id) => n + launchGrid(TRACKS[id], true).length, 0);
  const limit = budget * perDesign, started = Date.now();
  let history = [], designs;
  if (method === "genetic-staged") ({ designs } = await staged({ tracks, limit, seed, history, starters: starterPack(starters).map((s) => s.design) }));
  else {
    const env = createEnv({ tracks, budget, model: `${method}-env`, starters });
    await POLICIES[method](env, seed, { workers: 0 });
    let plane;
    history = env.history.map((h) => {
      if (h.score >= h.best) plane = h.plane;
      return { throws: h.flights, seconds: h.seconds, best: h.best, plane };
    });
    designs = env.designs;
  }
  const searchSeconds = (Date.now() - started) / 1000;
  const scored = new Map();
  const checkpoints = CHECKPOINTS.map((share) => {
    const at = history.findLast((h) => h.throws <= share * limit) ?? history[0];
    const key = JSON.stringify(at.plane.folds ? at.plane : null);
    if (!scored.has(key)) scored.set(key, judgeSubmission(at.plane, { tracks, meta: { model: `${method}-env` } }));
    const final = scored.get(key);
    return { share, throws: at.throws, seconds: at.seconds, practice: at.best, final: final.compositeScore,
      tracks: Object.fromEntries(Object.entries(final.tracks).map(([k, v]) => [k, v.score])), design: at.plane };
  });
  return { method, tracks, budget, seed, starters: starters.map((s) => s.name), simHash: computeSimHash(), designs, throws: history.at(-1).throws, searchSeconds, checkpoints };
}

export const jobName = ({ method, tracks, budget, seed }) =>
  `${method}-${tracks.length > 1 ? "all" : tracks[0]}-b${budget}-s${seed}.json`;

async function runAll({ methods, groups, seeds, budget, workers, out, minutes, starters }) {
  fs.mkdirSync(out, { recursive: true });
  // One task group at a time and one seed at a time, so a stopped run still compares every method.
  const jobs = groups.flatMap((tracks) => seeds.flatMap((seed) => methods.map((method) => ({ method, tracks, budget, seed, starters }))))
    .filter((job) => !fs.existsSync(path.join(out, jobName(job))));
  console.log(`${jobs.length} runs to do on ${workers} threads`);
  const deadline = minutes ? Date.now() + minutes * 60000 : Infinity;
  let next = 0, done = 0, failed = 0;
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, () => new Promise((resolve, reject) => {
    const w = new Worker(file, { workerData: { compare: true } });
    const send = () => {
      if (next >= jobs.length || Date.now() > deadline) return w.terminate().then(resolve);
      w.job = jobs[next++];
      w.postMessage(w.job);
    };
    w.on("error", reject);
    w.on("message", ({ result, error }) => {
      const name = jobName(w.job);
      if (error) { failed++; console.log(`FAILED ${name}: ${error}`); }
      else {
        fs.writeFileSync(path.join(out, `${name}.tmp`), JSON.stringify(result));
        fs.renameSync(path.join(out, `${name}.tmp`), path.join(out, name));
        console.log(`${++done}/${jobs.length} ${name} final ${result.checkpoints.at(-1).final} in ${result.searchSeconds.toFixed(0)}s`);
      }
      send();
    });
    send();
  })));
  if (failed) process.exitCode = 1;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => a.length < 2 ? 0 : Math.sqrt(a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1));

// Final scores by task and method, at every checkpoint.
export function summarize(results) {
  const rows = new Map();
  for (const r of results) for (const c of r.checkpoints) {
    const task = r.tracks.length > 1 ? "all" : r.tracks[0];
    const key = [task, r.method, c.share].join();
    if (!rows.has(key)) rows.set(key, { task, method: r.method, share: c.share, final: [], practice: [], seconds: [], designs: [] });
    const row = rows.get(key);
    row.final.push(c.final); row.practice.push(c.practice); row.seconds.push(c.seconds); row.designs.push(r.designs);
  }
  return [...rows.values()].map((r) => ({ task: r.task, method: r.method, share: r.share, runs: r.final.length,
    mean: +mean(r.final).toFixed(1), sd: +sd(r.final).toFixed(1), min: Math.min(...r.final), max: Math.max(...r.final),
    practice: +mean(r.practice).toFixed(1), seconds: +mean(r.seconds).toFixed(0), designs: +mean(r.designs).toFixed(0) }));
}

function report(out) {
  const results = fs.readdirSync(out).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(out, f), "utf8")));
  const rows = summarize(results);
  const columns = Object.keys(rows[0]);
  fs.writeFileSync(path.join(out, "summary.csv"), [columns.join(), ...rows.map((r) => columns.map((c) => r[c]).join())].join("\n") + "\n");
  const tasks = [...new Set(rows.map((r) => r.task))], methods = METHODS.filter((m) => rows.some((r) => r.method === m));
  console.log(`| Task | ${methods.join(" | ")} |\n|---|${methods.map(() => "---:|").join("")}`);
  for (const task of tasks) console.log(`| ${task} | ${methods.map((m) => {
    const r = rows.find((x) => x.task === task && x.method === m && x.share === 1);
    return r ? `${r.mean} ± ${r.sd}${r.runs < 10 ? ` (${r.runs})` : ""}` : "";
  }).join(" | ")} |`);
}

async function main() {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { methods: string, tracks: string, seeds: string, budget: string, workers: string,
    minutes: string, out: string, starters: string, report: { type: "boolean" } } });
  const out = path.resolve(v.out ?? "runs/compare");
  if (v.report) return report(out);
  const methods = v.methods ? v.methods.split(",") : METHODS;
  // "each" is every task on its own, "all" is one design scored on all of them.
  const groups = (v.tracks ?? "each,all").split(",").flatMap((t) => t === "each" ? ALL_TRACKS.map((id) => [id]) : t === "all" ? [ALL_TRACKS] : [[t]]);
  const seeds = Array.from({ length: Number(v.seeds ?? 10) }, (_, i) => i + 1);
  const budget = Number(v.budget ?? 1000), workers = Number(v.workers ?? os.availableParallelism());
  if (!methods.every((m) => METHODS.includes(m)) || !groups.every((g) => g.every((t) => Object.hasOwn(TRACKS, t))) ||
      ![seeds.length, budget, workers].every((n) => Number.isSafeInteger(n) && n > 0))
    throw Error("Invalid settings");
  await runAll({ methods, groups, seeds, budget, workers, out, minutes: Number(v.minutes ?? 0), starters: loadStarters(v.starters) });
}

if (!isMainThread && workerData?.compare)
  parentPort.on("message", async (job) => {
    try { parentPort.postMessage({ result: await runOne(job) }); }
    catch (error) { parentPort.postMessage({ error: error.stack }); }
  });
else if (process.argv[1] === file) await main();
