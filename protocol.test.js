import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileSubmission } from "./bench/schema.js";
import { paper } from "./sim/paper.js";
import { fly } from "./sim/panelFlight.js";
import { TRACKS, evaluateTrack, launchGrid, normalizeScore, stockFor } from "./bench/judge.js";
import { main } from "./bench/experiments.mjs";
import { verify } from "./bench/replay.mjs";
import sample from "./bench/submissions/sample-swept-needle.json" with { type: "json" };
const { entry } = compileSubmission(sample);

test("development angles are disjoint and every wind is paired", () => {
  for (const track of Object.values(TRACKS)) {
    const development = launchGrid(track, true);
    for (const t of development) assert.ok(!track.throws.some(f => f.angle === t.angle));
    for (const grid of [development, track.throws]) for (const t of grid)
      assert.ok(grid.some(f => f.angle === t.angle && f.speed === t.speed && f.wind === -t.wind));
  }
  assert.equal(stockFor(["humid_thin", "wr_distance"]), 120);
  assert.throws(() => stockFor(["cruiser", "cruiser"]));
  assert.throws(() => stockFor([]));
  assert.deepEqual([-1,0,5,10,15,20,30].map(x => normalizeScore(x,10,20)), [0,0,10,20,60,100,100]);
});

test("reversing the launch grid preserves every individual flight across all copies", () => {
  const track = TRACKS.crosswind;
  const a = evaluateTrack(entry, track.id);
  assert.equal(a.trials.length, 24);
  assert.equal(a.failedBuilds, 0);
  assert.equal(a.trials.filter(t => t.wind > 0).length, 12);
  const original = track.throws;
  try {
    track.throws = [...original].reverse();
    const b = evaluateTrack(entry, track.id);
    assert.equal(a.score, b.score);
    for (const seed of [null, 4201, 9107])
      assert.deepEqual(a.trials.filter(t => t.seed === seed), b.trials.filter(t => t.seed === seed).reverse());
  } finally { track.throws = original; }
});

test("point mass obeys the parallel axis theorem and affects flight", () => {
  const { options, payload } = TRACKS.tail_payload;
  const base = paper(entry, options).b;
  const withClip = xBodyM => paper(entry, { ...options, payload: { ...payload, xBodyM } });
  const aft = withClip(-0.08), front = withClip(0.08);
  const m = base.mass, p = payload.massKg;
  assert.ok(Math.abs(aft.b.mass - m - p) < 1e-14);
  assert.ok(Math.abs(aft.b.cg[0] - (base.cg[0]*m - 0.08*p)/(m+p)) < 1e-14);
  const delta = m*p/(m+p)*((base.cg[0]+0.08)**2 + base.cg[2]**2);
  assert.ok(Math.abs(aft.b.I[1][1] - base.I[1][1] - delta) < 1e-14);
  const distance = sheet => fly(sheet.b, { sheet, speed: 12, dt: 0.001 }).at(-1).pos[0];
  assert.ok(Math.abs(distance(aft) - distance(front)) > 0.01);
});

test("the ceiling deflects the plane without ending the flight", () => {
  const sheet = paper(entry, TRACKS.ceiling_cap.options);
  const path = fly(sheet.b, { sheet, angle: 45, speed: 15, ceilingM: 2.8, dt: 0.001 });
  const first = path.findIndex(p => p.ceilingHit);
  assert.ok(first > 0 && first < path.length - 50);
  assert.ok(path.every(p => p.top <= 2.8 + 1e-9));
  const open = paper(entry, TRACKS.ceiling_cap.options);
  const free = fly(open.b, { sheet: open, angle: 45, speed: 15, dt: 0.001 });
  assert.ok(Math.max(...free.map(p => p.top)) > 2.8);
});

test("offline provider fixture checks selection, independent context, tool budget and replay", async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "paperbench-"));
  const key = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture";
  t.after(() => {
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
    fs.rmSync(out, { recursive: true });
  });
  const args = ["--provider","openai","--model","fixture","--out",out,"--tracks","ceiling_cap"];
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, req) => {
    if (url.endsWith("/responses")) return Response.json({
      output: ["inspect_geometry", "simulate_plane", "submit_final"].map((name, i) =>
        ({ type: "function_call", call_id: String(i), name, arguments: JSON.stringify({ design: i === 2 ? {} : sample }) })),
    });
    messages.push(JSON.parse(req.body).messages);
    return Response.json({ choices: [{ message: { content: messages.length % 2 ? JSON.stringify(sample) : "{}" } }] });
  });
  const read = file => JSON.parse(fs.readFileSync(file));
  const [text, independent, agent] = [
    ...(await main([...args,"--turns","2"])),
    ...(await main([...args,"--turns","2","--independent"])),
    ...(await main([...args,"--agentic","--max-tools","2"])),
  ].map(read);
  assert.equal(text.entries[0].selectedTurn, 1);
  assert.equal(text.entries[0].history[0].tracks.ceiling_cap.split, "development");
  assert.equal(text.entries[0].tracks.ceiling_cap.split, "final");
  assert.deepEqual(messages.map(m => m.length), [2,4,2,2]);
  assert.equal(agent.entries[0].usage.toolCalls, 2);
  assert.equal(agent.entries[0].selection, "development");
  for (const run of [text, independent, agent]) verify(run);
  text.entries[0].compositeScore++;
  assert.throws(() => verify(text));
});

test("paired estimates use complete blocks, retain invalid zeros and exclude infrastructure failures", async () => {
  const { summarize } = await import("./bench/summarize.mjs");
  const session = (condition, replicate, score) => ({
    config: { group: "fixture", condition, replicate, incomplete: score === null },
    entries: score === null ? [] : [{ ok: score > 0, compositeScore: score }],
  });
  const sessions = [session("text",1,0),session("text",2,20),session("text",3,null),
    session("vision",1,5),session("vision",2,25),session("vision",3,10)];
  const [result] = summarize(sessions);
  assert.deepEqual(result.conditions.text,
    { n:2, mean:10, ci95:[0,20], incomplete:1, infrastructureFailures:1, valid:1, validMean:20, truncated:0 });
  assert.deepEqual(result.differences["vision minus text"], { n:2, mean:5, ci95:[5,5], missingPairs:1 });
  assert.throws(() => summarize([sessions[0], sessions[0]]));
});

test("a symmetric plane stays straight after hitting the ceiling", () => {
  const sheet = paper(entry, TRACKS.ceiling_cap.options);
  const path = fly(sheet.b, { sheet, angle: 8, speed: 13, offset: 1.5, ceilingM: 2.8, dt: 0.001 });
  assert.ok(path.some(p => p.ceilingHit));
  assert.ok(Math.abs(path.at(-1).pos[1]) < 1e-6, `drift ${path.at(-1).pos[1]} m`);
});

test("a mirrored design flies the mirrored path", () => {
  // Dropping the first fold of this winner leaves a symmetric outline whose two halves are meshed
  // differently once the fold order is mirrored, which used to shift the lift.
  const winner = compileSubmission(JSON.parse(fs.readFileSync(new URL("./bench/submissions/genetic-ceiling-cap.json", import.meta.url)))).entry;
  const actions = winner.actions.slice(1);
  const mirrored = actions.map(a => a.type === "keel" ? a : { ...a, n: [-a.n[0], a.n[1]] });
  const end = (list, wind) => {
    const sheet = paper({ ...winner, actions: list }, TRACKS.cruiser.options);
    return fly(sheet.b, { sheet, speed: 12, angle: 6, wind, dt: 0.001 }).at(-1).pos;
  };
  const a = end(actions, 0.4), b = end(mirrored, -0.4);
  assert.ok(Math.hypot(a[0] - b[0], a[1] + b[1]) < 1e-9);
});
