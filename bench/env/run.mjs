// node bench/env/run.mjs --policy genetic --tracks cruiser --budget 300 --repeats 3 --out runs/env
// Every policy is given the same starter pack. --starters pack.json|none changes it.
// --workers N flies genetic and random-folds on N threads (default: all cores). Results do not change.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { ALL_TRACKS, CORE_TRACKS } from "../judge.js";
import { computeSimHash } from "../runner.js";
import { createEnv } from "./env.mjs";
import { POLICIES } from "./policies.mjs";
import { loadStarters } from "./starters.mjs";

export async function runPolicy({ policy, tracks, budget, seed, workers = 0, starters = loadStarters() }) {
  const run = POLICIES[policy];
  if (!run) throw Error(`Unknown policy ${policy}`);
  const env = createEnv({ tracks, budget, model: `${policy}-env`, starters });
  const started = Date.now();
  await run(env, seed, { workers });
  return {
    policy, tracks, budget, seed, starters: starters.map((s) => s.name), simHash: computeSimHash(),
    designs: env.designs, flights: env.flights, invalid: env.invalid, seconds: (Date.now() - started) / 1000,
    practiceScore: env.best?.score ?? 0, finalScore: env.final()?.compositeScore ?? 0,
    design: env.best?.design ?? null, history: env.history,
  };
}

export async function main(args) {
  const string = { type: "string" };
  const { values: v } = parseArgs({ args, options: {
    policy: string, tracks: string, budget: string, seed: string, repeats: string, workers: string, out: string, starters: string,
  } });
  const starters = loadStarters(v.starters);
  const policies = !v.policy || v.policy === "all" ? Object.keys(POLICIES) : v.policy.split(",");
  const tracks = !v.tracks ? ["cruiser"] : v.tracks === "all" ? ALL_TRACKS : v.tracks === "core" ? CORE_TRACKS : v.tracks.split(",");
  const budget = Number(v.budget ?? 100), seed = Number(v.seed ?? 1), repeats = Number(v.repeats ?? 1),
    workers = Number(v.workers ?? os.availableParallelism());
  if (![seed, repeats, workers].every(Number.isSafeInteger) || workers < 0 || repeats < 1 || !policies.every((p) => Object.hasOwn(POLICIES, p)))
    throw Error("Invalid settings");
  const folder = path.resolve(v.out ?? "runs/env");
  fs.mkdirSync(folder, { recursive: true });
  const files = [];
  for (let i = 0; i < repeats; i++) {
    for (const policy of policies) {
      const result = await runPolicy({ policy, tracks, budget, seed: seed + i, workers, starters });
      const file = path.join(folder, `${policy}-${tracks.join("+")}-b${budget}-s${seed + i}.json`);
      fs.writeFileSync(file, JSON.stringify(result, null, 2));
      files.push(file);
      console.log(`${policy} seed ${seed + i}: final ${result.finalScore}, practice ${result.practiceScore}, ${result.flights} flights, ${result.seconds.toFixed(0)}s → ${file}`);
    }
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
