import test from "node:test";
import assert from "node:assert/strict";
import { createEnv } from "./bench/env/env.mjs";
import { createFoldingEnv, STAGES } from "./bench/env/folding.mjs";
import { POLICIES } from "./bench/env/policies.mjs";
import { runSearch, toDesign, exampleParams } from "./bench/search.mjs";
import { judgeSubmission } from "./bench/judge.js";

const tracks = ["cruiser"];
const scores = (policy, budget, options) => {
  const env = createEnv({ tracks, budget });
  POLICIES[policy](env, 3, options);
  return env;
};

test("the environment scores a design exactly as the judge does", () => {
  const design = toDesign(exampleParams(), "example");
  const env = createEnv({ tracks, budget: 1 });
  const res = env.evaluate(design);
  const judged = judgeSubmission(design, { tracks, meta: { model: "env" }, quick: true });
  assert.equal(res.score, judged.compositeScore);
  assert.deepEqual(res.tracks, judged.tracks);
  assert.equal(env.flights, 2);
  assert.throws(() => env.evaluate(design), /Budget/);
});

test("invalid designs cost nothing", () => {
  const env = createEnv({ tracks, budget: 1 });
  assert.equal(env.evaluate({ folds: [] }).ok, false);
  assert.deepEqual([env.designs, env.flights, env.invalid, env.done], [0, 0, 1, false]);
});

test("random and local policies fly the same designs as the existing search baselines", () => {
  for (const policy of ["random", "local"]) {
    const env = scores(policy, 6);
    const old = runSearch({ strategy: policy, tracks, turns: 6, seed: 3 });
    assert.deepEqual(env.history.map((h) => h.score), old.history.map((h) => h.compositeScore), policy);
  }
});

test("every policy spends the same flight budget and repeats from its seed", () => {
  // Small population and batch so that breeding and policy updates happen within the budget.
  const options = { genetic: { population: 4 }, rl: { batch: 3 } };
  for (const policy of Object.keys(POLICIES)) {
    const a = scores(policy, 8, options[policy]), b = scores(policy, 8, options[policy]);
    assert.deepEqual([a.designs, a.flights], [8, 16], policy);
    assert.deepEqual(a.history.map((h) => h.score), b.history.map((h) => h.score), policy);
  }
});

test("folding one step at a time builds a design and rewards it only at the end", () => {
  const env = createEnv({ tracks, budget: 1 });
  const folding = createFoldingEnv(env);
  folding.reset();
  const steps = STAGES.map((s) => folding.step({
    toggles: s.toggles.map((k) => k === "useSweep"), values: s.values.map(() => 0.5),
  }));
  const last = steps.at(-1);
  assert.deepEqual(steps.map((s) => s.done), [false, false, false, false, false, true]);
  assert.ok(steps.slice(0, -1).every((s) => s.reward === 0));
  assert.deepEqual(last.info.result.design.folds.map((f) => f.type), ["wing_sweep", "keel"]);
  assert.equal(last.info.result.ok, true);
  assert.equal(last.reward, last.info.result.score / 100);
  assert.equal(env.designs, 1);
  assert.throws(() => folding.step({ toggles: [], values: [] }), /reset/);
});
