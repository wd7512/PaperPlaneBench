// The environment shared by every search policy: a design goes in, a score and flight
// diagnostics come out. It calls the judge, so scores match the rest of the benchmark.
// The budget counts designs that fly. A design that fails validation costs nothing.
import { compileSubmission } from "../schema.js";
import { TRACKS, judgeSubmission, launchGrid, stockFor } from "../judge.js";
import { toDesign } from "../search.mjs";

// Guards against a policy that only ever produces invalid designs.
const MAX_INVALID_PER_FLIGHT = 1000;

export function createEnv({ tracks = ["cruiser"], budget = 100, model = "env", onRecord } = {}) {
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
  const env = {
    tracks, budget, history: [], best: null, designs: 0, invalid: 0, flights: 0,
    get done() { return env.designs >= budget; },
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
