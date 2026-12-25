import test from "node:test";
import assert from "node:assert/strict";
import { createEnv } from "./bench/env/env.mjs";
import { createFoldingEnv, STAGES } from "./bench/env/folding.mjs";
import { POLICIES } from "./bench/env/policies.mjs";
import { runSearch, toDesign, exampleParams, examplePlane } from "./bench/search.mjs";
import { judgeSubmission } from "./bench/judge.js";
import { evolve } from "./bench/genetic.mjs";
import winner from "./bench/submissions/genetic-ceiling-cap.json" with { type: "json" };

const tracks = ["cruiser"];
const scores = async (policy, budget, options) => {
  const env = createEnv({ tracks, budget, ...options });
  await POLICIES[policy](env, 3, options);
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

test("random and local policies fly the same designs as the existing search baselines", async () => {
  for (const policy of ["random", "local"]) {
    // The baseline random search has no starter pack.
    const env = await scores(policy, 6, policy === "random" ? { starters: [] } : {});
    const old = runSearch({ strategy: policy, tracks, turns: 6, seed: 3 });
    assert.deepEqual(env.history.map((h) => h.score), old.history.map((h) => h.compositeScore), policy);
  }
});

test("every policy spends the same flight budget and repeats from its seed", async () => {
  // Small population and batch so that breeding and policy updates happen within the budget.
  const options = { genetic: { population: 4 }, "random-folds": { population: 4 }, rl: { batch: 3 } };
  for (const policy of Object.keys(POLICIES)) {
    const a = await scores(policy, 8, options[policy]), b = await scores(policy, 8, options[policy]);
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

test("the genetic policy is the genetic search itself", async () => {
  const env = await scores("genetic", 6, { population: 4 });
  const own = await evolve({ tracks, population: 4, generations: 2, seed: 3, starters: [examplePlane()] });
  assert.deepEqual(env.history.map((h) => h.score), own.history.flatMap((g) => g.scores));
});

test("the environment reproduces the saved genetic winner", () => {
  const env = createEnv({ tracks: ["ceiling_cap"], budget: 1 });
  assert.equal(env.final(winner).compositeScore, 96); // 97.8 before the ceiling contact fix
});

test("worker threads give the genetic policy the same history", async () => {
  const one = await scores("genetic", 6, { population: 4 });
  const two = await scores("genetic", 6, { population: 4, workers: 2 });
  assert.deepEqual(two.history.map((h) => [h.design, h.flights, h.score]), one.history.map((h) => [h.design, h.flights, h.score]));
});

test("every method is given the same starter pack and flies it first", async () => {
  const second = toDesign({ ...exampleParams(), dihedral: 10 }, "second");
  for (const starters of [[examplePlane()], [examplePlane(), second]]) {
    const runs = [];
    for (const policy of Object.keys(POLICIES))
      runs.push(await scores(policy, 4, { population: 4, batch: 3, starters }));
    const first = (env) => env.history.slice(0, starters.length).map((h) => h.score);
    for (const env of runs) assert.deepEqual(first(env), first(runs[0]));
    assert.equal(new Set(first(runs[0])).size, starters.length);
  }
  const env = createEnv({ tracks, budget: 2 });
  assert.equal(env.start(), env.start());
  assert.equal(env.designs, 1);
});

test("a starter outside the shared search space is refused", () => {
  const design = examplePlane();
  design.folds[1].nose_x_mm = 10;
  assert.throws(() => createEnv({ starters: [design] }), /search space/);
  assert.throws(() => createEnv({ starters: [examplePlane(), examplePlane()] }), /repeats/);
});

test("without a starter pack every method still spends its budget", async () => {
  for (const policy of Object.keys(POLICIES))
    assert.equal((await scores(policy, 4, { population: 4, batch: 3, starters: [] })).designs, 4, policy);
});
