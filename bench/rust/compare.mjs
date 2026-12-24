// Runs the judge's parts both ways on the same planes and reports how far apart they are.
//   node bench/rust/compare.mjs [--planes 28] [--seed 99]
import { isDeepStrictEqual, parseArgs } from "node:util";
import { ALL_TRACKS, TRACKS, launchGrid } from "../judge.js";
import { compileSubmission } from "../schema.js";
import { express, sampleGenome } from "../genetic.mjs";
import { paper } from "../../sim/paper.js";
import { fly } from "../../sim/panelFlight.js";
import { influence } from "../../sim/vlm.js";
import { rng } from "../../sim/sheet.js";
import { fly as flyRust } from "./flight.mjs";
import { influence as influenceRust } from "./vlm.mjs";
import { call } from "./wasm.mjs";

const { values: v } = parseArgs({ options: { planes: { type: "string" }, seed: { type: "string" } } });
if (!call) throw Error("The Rust module is not in use. Build it with npm run build:rust and unset PPB_ENGINE.");
const count = Number(v.planes ?? 28), random = rng(Number(v.seed ?? 99));
let designs = 0, lattices = 0, flights = 0, worst = 0;
while (designs < count) {
  const c = compileSubmission(express(sampleGenome(random)), { microns: 120 });
  if (!c.ok) continue;
  const track = TRACKS[ALL_TRACKS[designs++ % ALL_TRACKS.length]];
  const options = { ...track.options, payload: track.payload };
  const patches = paper(c.entry, options).b.patches;
  const js = influence(patches), rs = influenceRust(patches);
  // Bit for bit: every entry of the matrix and the summary numbers.
  if (js === null ? rs !== null : !isDeepStrictEqual([js.wing, js.G, js.symmetric, js.cla, js.area], [rs.wing, rs.G, rs.symmetric, rs.cla, rs.area]))
    lattices++;
  for (const launch of launchGrid(track, true)) {
    const settings = { ceilingM: track.ceilingM, ...track.flight, ...launch, dt: 0.001 };
    const a = paper(c.entry, options), b = paper(c.entry, options);
    const x = fly(a.b, { sheet: a, ...settings }), y = flyRust(b.b, { sheet: b, ...settings });
    let apart = x.length === y.length ? 0 : Infinity;
    for (let i = 0; i < Math.min(x.length, y.length); i++)
      for (let k = 0; k < 3; k++) apart = Math.max(apart, Math.abs(x[i].pos[k] - y[i].pos[k]));
    flights++;
    worst = Math.max(worst, apart);
  }
}
console.log(`${designs} planes: ${designs - lattices} wing lattices identical, ${lattices} different`);
console.log(`${flights} practice flights: largest position difference ${worst.toExponential(1)} m`);
if (lattices || worst > 1e-9) process.exitCode = 1;
