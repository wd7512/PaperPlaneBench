// The environment shared by every search policy: a design goes in, a score and flight
// diagnostics come out. It calls the judge, so scores match the rest of the benchmark.
// The budget counts designs that fly. A design that fails validation costs nothing.
import { compileSubmission } from "../schema.js";
import { TRACKS, judgeSubmission, launchGrid, stockFor } from "../judge.js";
import { toDesign } from "../search.mjs";
import { loadStarters, starterPack } from "./starters.mjs";

// Guards against a policy that only ever produces invalid designs.
const MAX_INVALID_PER_FLIGHT = 1000;

export function createEnv({ tracks = ["cruiser"], budget = 100, model = "env", onRecord, starters = loadStarters() } = {}) {
  const microns = stockFor(tracks);
  if (!Number.isSafeInteger(budget) || budget < 1) throw Error("Invalid budget");
  const flightsPerDesign = tracks.reduce((n, id) => n + launchGrid(TRACKS[id], true).length, 0);
  const started = Date.now();
  const log = (out) => {
    if (!env.best || out.score > env.best.score) env.best = out;
    const record = { design: env.designs, flights: env.flights, seconds: (Date.now() - started) / 1000,
      score: out.score, best: env.best.score, plane: out.design };
    env.history.push(record);
    onRecord?.(record);
  };
  let flown;
  const env = {
    tracks, budget, starters: starterPack(starters), history: [], best: null, designs: 0, invalid: 0, flights: 0,
    get done() { return env.designs >= budget; },
    // Fly the starter pack, once. It counts against the budget like any other design.
    start() {
      return flown ??= env.starters.map((s) => {
        const res = env.evaluate(s.design);
        if (!res.ok) throw Error(`Starter ${s.design.name} is not valid for these tracks: ${res.code}`);
        return { ...s, score: res.score };
      });
    },
    // Free validity check.
    valid: (design) => compileSubmission(design, { microns }).ok,
    // `input` is either search-space parameters or a full design JSON.
    evaluate(input) {
      if (env.done) throw Error("Budget used up");
      const design = input.folds ? input : toDesign(input, `${model} #${env.designs + 1}`);
      const res = judgeSubmission(design, { tracks, meta: { model }, quick: true });
      if (res.ok) {
        env.designs++;
        env.flights += flightsPerDesign;
      } else if (++env.invalid > MAX_INVALID_PER_FLIGHT * budget) {
        throw Error(`Too many invalid designs, last ${res.code}`);
      }
      const out = { ok: res.ok, code: res.code || null, score: res.compositeScore,
        feedback: res.feedback, tracks: res.tracks, design };
      if (res.ok) log(out);
      return out;
    },
    // Count a valid design that was flown elsewhere, for example by a pool of worker threads.
    record(design, score) {
      if (env.done) throw Error("Budget used up");
      env.designs++;
      env.flights += flightsPerDesign;
      log({ ok: true, code: null, score, design });
    },
    // Held-out score of a design: full launch grid and perturbed copies. Does not use the budget.
    final(design = env.best?.design) {
      if (!design) return null;
      return judgeSubmission(design, { tracks, meta: { model } });
    },
  };
  return env;
}
