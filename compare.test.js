import test from "node:test";
import assert from "node:assert/strict";
import { jobName, runOne, summarize } from "./bench/compare.mjs";

test("a comparison run is scored on the final launches at each checkpoint", async () => {
  const job = { method: "random", tracks: ["cruiser"], budget: 4, seed: 1 };
  const result = await runOne(job);
  assert.equal(jobName(job), "random-cruiser-b4-s1.json");
  assert.equal(result.designs, 4);
  assert.deepEqual(result.checkpoints.map((c) => c.share), [0.001, 0.1, 0.25, 0.5, 1]);
  assert.equal(summarize([result, result]).at(-1).runs, 2);
});

test("staged genetic search stops at the same number of practice throws", async () => {
  const result = await runOne({ method: "genetic-staged", tracks: ["cruiser"], budget: 4, seed: 1 });
  assert.ok(result.throws >= 8 && result.throws < 13, `${result.throws} throws`);
});
