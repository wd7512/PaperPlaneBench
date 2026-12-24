// node bench/env/run.mjs --policy genetic --tracks cruiser --budget 300 --repeats 3 --out runs/env
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { ALL_TRACKS, CORE_TRACKS } from "../judge.js";
import { computeSimHash } from "../runner.js";
import { createEnv } from "./env.mjs";
import { POLICIES } from "./policies.mjs";

export async function runPolicy({ policy, tracks, budget, seed }) {
  const run = POLICIES[policy];
  if (!run) throw Error(`Unknown policy ${policy}`);
  const env = createEnv({ tracks, budget, model: `${policy}-env` });
  const started = Date.now();
  await run(env, seed);
  return {
    policy, tracks, budget, seed, simHash: computeSimHash(),
    designs: env.designs, flights: env.flights, invalid: env.invalid, seconds: (Date.now() - started) / 1000,
    practiceScore: env.best?.score ?? 0, finalScore: env.final()?.compositeScore ?? 0,
    design: env.best?.design ?? null, history: env.history,
  };
}

export async function main(args) {
  const string = { type: "string" };
  const { values: v } = parseArgs({ args, options: {
    policy: string, tracks: string, budget: string, seed: string, repeats: string, out: string,
  } });
  const policies = !v.policy || v.policy === "all" ? Object.keys(POLICIES) : v.policy.split(",");
  const tracks = !v.tracks ? ["cruiser"] : v.tracks === "all" ? ALL_TRACKS : v.tracks === "core" ? CORE_TRACKS : v.tracks.split(",");
  const budget = Number(v.budget ?? 100), seed = Number(v.seed ?? 1), repeats = Number(v.repeats ?? 1);
  if (![seed, repeats].every(Number.isSafeInteger) || repeats < 1 || !policies.every((p) => Object.hasOwn(POLICIES, p)))
    throw Error("Invalid settings");
  const folder = path.resolve(v.out ?? "runs/env");
  fs.mkdirSync(folder, { recursive: true });
  const files = [];
  for (let i = 0; i < repeats; i++) {
    for (const policy of policies) {
      const result = await runPolicy({ policy, tracks, budget, seed: seed + i });
      const file = path.join(folder, `${policy}-${tracks.join("+")}-b${budget}-s${seed + i}.json`);
      fs.writeFileSync(file, JSON.stringify(result, null, 2));
      files.push(file);
      console.log(`${policy} seed ${seed + i}: final ${result.finalScore}, practice ${result.practiceScore}, ${result.flights} flights, ${result.seconds.toFixed(0)}s → ${file}`);
    }
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
