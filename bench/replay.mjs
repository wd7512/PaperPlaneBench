// Recompute a saved v4 session without any network requests.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { manifest } from "./experiments.mjs";
import { judgeSubmission } from "./judge.js";
import { evaluateReferences } from "./runner.js";
import { extractJson } from "./schema.js";
import { runSearch } from "./search.mjs";

// Equal, allowing the round-off between the Rust and JavaScript flight engines (3e-8 m on long flights).
function close(actual, expected, message = "differs", at = "") {
  if (typeof expected === "number" && typeof actual === "number")
    return assert.ok(Math.abs(actual - expected) <= 1e-6, `${message}${at}: ${actual} != ${expected}`);
  if (expected === null || typeof expected !== "object" || actual === null || typeof actual !== "object")
    return assert.equal(actual, expected, message + at);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), message + at);
  for (const k of Object.keys(expected)) close(actual[k], expected[k], message, `${at}.${k}`);
}

export function verify(run) {
  const local = manifest();
  for (const key of ["version", "simHash", "hashes", "prompt", "tracks", "seeds"])
    assert.deepEqual(run[key], local[key], key + " differs from installed protocol");
  if (JSON.stringify(run.runtime) !== JSON.stringify(local.runtime))
    console.warn("Different runtime, comparing outputs exactly", run.runtime, local.runtime);
  assert.ok(!run.config.incomplete && run.entries.length, "Incomplete session");
  const tracks = run.config.tracks;
  const advice = run.config.feedback !== "raw";
  let refs;
  for (const row of run.entries) {
    const meta = { model: row.model };
    if (row.isReference) {
      refs ??= evaluateReferences(tracks);
      // Historical reference IDs are not unique. Match against the frozen design name.
      const matches = refs.filter(r => r.entry.name === row.entry.name);
      assert.equal(matches.length, 1, "Unknown or ambiguous reference design");
      close(row, JSON.parse(JSON.stringify(matches[0])), row.entry.name + " differs");
      continue;
    }
    if (row.provider === "search") {
      // Search baselines are deterministic given the seed: regenerate the whole session.
      const again = runSearch({ strategy: row.model.replace(/-search$/, ""), tracks, turns: run.config.budget.turns, seed: run.config.seed });
      close(row, JSON.parse(JSON.stringify(again)), "Search session differs");
      continue;
    }
    if (row.selectedTurn) {
      assert.equal(row.history.length, run.config.budget.turns);
      let best;
      for (const turn of row.history) {
        const dev = judgeSubmission(turn.reply, { tracks, meta, quick: true, keepSamplePath: run.config.condition === "vision", advice });
        close(turn.tracks, JSON.parse(JSON.stringify(dev.tracks)));
        if (run.config.condition === "vision" && turn.ok && turn.turn < row.history.length)
          assert.ok(turn.imageBase64?.startsWith("iVBOR"), "Missing PNG feedback");
        assert.equal(turn.feedback, dev.feedback);
        assert.equal(turn.compositeScore, dev.compositeScore);
        assert.equal(turn.ok, dev.ok);
        if (!best || turn.compositeScore > best.compositeScore || (!best.ok && turn.ok)) best = turn;
      }
      assert.equal(best.turn, row.selectedTurn);
      assert.equal(best.reply, row.finalRaw);
    }
    if (row.trace) {
      const calls = row.trace.flatMap(step => step.tools);
      assert.equal(calls.length, row.usage.toolCalls);
      assert.ok(calls.length <= run.config.budget.tools);
      let best = null, score = -1;
      for (const call of calls) {
        const design = call.args?.design || call.args;
        if (call.name === "submit_final") assert.deepEqual(row.finalRaw, design);
        if (call.name !== "simulate_plane") continue;
        const dev = judgeSubmission(design, { tracks, meta, quick: true, advice });
        assert.equal(dev.feedback, call.result.feedback);
        if (dev.ok && dev.compositeScore > score) { best = design; score = dev.compositeScore; }
      }
      if (row.selection === "development") assert.deepEqual(row.finalRaw, best);
      if (row.selection === "raw-text") {
        assert.equal(row.finalRaw, row.trace.at(-1).text);
        assert.ok(extractJson(row.finalRaw), "Raw-text submission has no design");
      }
    }
    if (row.code === "NO_SUBMISSION") {
      assert.equal(row.finalRaw, null);
      assert.equal(row.compositeScore, 0);
      continue;
    }
    const result = judgeSubmission(row.finalRaw, { tracks, meta });
    for (const [key, value] of Object.entries(JSON.parse(JSON.stringify(result))))
      close(row[key], value, row.model + " differs on " + key);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error("Pass one or more saved run JSON files");
  for (const file of process.argv.slice(2)) {
    verify(JSON.parse(fs.readFileSync(file)));
    console.log("Verified", file);
  }
}
