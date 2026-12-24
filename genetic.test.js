import test from "node:test";
import assert from "node:assert/strict";
import { crossover, evolve, exampleGenome, express, mutate, sampleGenome, summarizeProfile } from "./bench/genetic.mjs";
import { exampleParams, toDesign } from "./bench/search.mjs";
import { rng } from "./sim/sheet.js";
import { compileSubmission } from "./bench/schema.js";
import { judgeSubmission } from "./bench/judge.js";

const tracks = ["ceiling_cap"];

test("the example genome compiles to the example design", () => {
  const actions = (d) => { const c = compileSubmission(d); return { actions: c.entry.actions, shaping: c.entry.shaping }; };
  assert.deepEqual(actions(express(exampleGenome())), actions(toDesign(exampleParams(), "example")));
});

test("operators leave parents unchanged and often give foldable children", () => {
  const random = rng(7);
  let ok = 0;
  for (let i = 0; i < 200; i++) {
    const a = sampleGenome(random), b = sampleGenome(random), before = JSON.stringify([a, b]);
    const child = mutate(crossover(a, b, random), random);
    assert.equal(JSON.stringify([a, b]), before);
    assert.ok(child.flat.length >= 1 && child.flat.length <= 5);
    if (compileSubmission(express(child)).ok) ok++;
  }
  assert.ok(ok > 40, `${ok} of 200 children compile`);
});

test("a run is repeatable, does not depend on workers, and reports the judged score", async () => {
  const options = { tracks, population: 6, generations: 2, seed: 3 };
  const [one, two] = await Promise.all([evolve(options), evolve({ ...options, workers: 2 })]);
  for (const key of ["design", "devScore", "finalScore", "evaluations", "rejected", "history", "ancestry"]) assert.deepEqual(one[key], two[key]);
  assert.equal(one.evaluations, 10); // two elites are kept, not flown again
  assert.deepEqual(one.ancestry.at(-1).design, one.design);
  const ids = one.ancestry.map((p) => p.id);
  assert.ok(one.ancestry.every((p) => p.parents.every((id) => ids.includes(id) && id < p.id)));
  assert.ok(one.history[1].best >= one.history[0].best);
  assert.equal(judgeSubmission(one.design, { tracks }).compositeScore, one.finalScore);
});

test("the profile summary leaves out idle time", () => {
  const frame = (id, functionName, url) => ({ id, callFrame: { functionName, url, lineNumber: 4 } });
  const r = summarizeProfile({ nodes: [frame(1, "flow", "file:///x/paper.js"), frame(2, "(idle)", "")], samples: [1, 2, 1], timeDeltas: [10, 1000, 30] });
  assert.deepEqual(r.files, [{ name: "paper.js", percent: 100 }]);
  assert.equal(r.functions[0].name, "paper.js:5 flow");
});
