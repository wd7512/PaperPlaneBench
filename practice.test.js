import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStagedPool, evaluate, flyThrow, practiceThrows } from "./bench/practice.mjs";
import { ALL_TRACKS, TRACKS, judgeSubmission, launchGrid, normalizeScore, stockFor } from "./bench/judge.js";
import { compileSubmission } from "./bench/schema.js";
import { exampleParams, toDesign } from "./bench/search.mjs";

const tracks = ["ceiling_cap"];
const design = toDesign(exampleParams(), "example");
const flat = { ...design, folds: design.folds.map((f) => (f.type === "keel" ? { ...f, dihedral_deg: 0 } : f)) };

test("practice never repeats a final launch and stays inside the track's range", () => {
  for (const id of ALL_TRACKS) {
    const track = TRACKS[id], throws = practiceThrows(track);
    for (const th of throws) {
      assert.ok(!track.throws.some((f) => f.speed === th.speed && f.angle === th.angle), id);
      for (const key of ["speed", "angle"]) {
        const values = track.throws.map((f) => f[key]);
        assert.ok(th[key] >= Math.min(...values) && th[key] <= Math.max(...values), id);
      }
    }
    // Mirrored winds alone give a symmetric plane the same distance twice.
    assert.equal(new Set(throws.map((t) => `${t.speed} ${t.angle}`)).size, throws.length, id);
  }
});

test("a throw is flown the way the judge flies it", () => {
  const { entry } = compileSubmission(design, { microns: stockFor(tracks) });
  const track = TRACKS.ceiling_cap;
  const values = launchGrid(track, true).map((th) => flyThrow(entry, track, th));
  const score = normalizeScore((values[0] + values[1]) / 2, track.dartRef, track.champRef);
  assert.equal(+score.toFixed(1), judgeSubmission(design, { tracks, quick: true }).compositeScore);
});

test("a design under the bar flies one throw and ranks below", () => {
  const full = evaluate(design, tracks), dropped = evaluate(design, tracks, 101);
  assert.equal(full.throws, 5);
  assert.equal(dropped.throws, 1);
  assert.equal(dropped.score, full.first / 2);
});

test("a saved run is read back without flying, and survives a cut-off line", async () => {
  const saveFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "practice-")), "run.jsonl");
  const designs = [design, flat];
  const one = createStagedPool({ tracks, saveFile });
  const flown = await one.map(designs);
  fs.appendFileSync(saveFile, '{"key":"cut');
  const two = createStagedPool({ tracks, saveFile, workers: 2 });
  assert.deepEqual(await two.map(designs), flown);
  assert.equal(two.stats.resumed, 2);
  await two.close();
  assert.throws(() => createStagedPool({ tracks: ["cruiser"], saveFile }), /different settings/);
});
