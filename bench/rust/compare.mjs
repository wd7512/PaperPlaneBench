// Flies the same planes with the JavaScript and Rust flight loops and reports how far apart they are.
//   node bench/rust/compare.mjs [--planes 28] [--seed 99]
import { parseArgs } from "node:util";
import { ALL_TRACKS, TRACKS, evaluateTrack, launchGrid } from "../judge.js";
import { compileSubmission } from "../schema.js";
import { express, sampleGenome } from "../genetic.mjs";
import { paper } from "../../sim/paper.js";
import { fly } from "../../sim/panelFlight.js";
import { rng } from "../../sim/sheet.js";
import { flyRust } from "./flight.mjs";
import { evaluateRust } from "./evaluate.mjs";

const { values: v } = parseArgs({ options: { planes: { type: "string" }, seed: { type: "string" } } });
const count = Number(v.planes ?? 28), random = rng(Number(v.seed ?? 99));
let flights = 0, exact = 0, worstPath = 0, worstScore = 0, designs = 0;
while (designs < count) {
  const c = compileSubmission(express(sampleGenome(random)), { microns: 120 });
  if (!c.ok) continue;
  const track = TRACKS[ALL_TRACKS[designs++ % ALL_TRACKS.length]];
  for (const launch of launchGrid(track, true)) {
    const options = { ...track.options, payload: track.payload };
    const settings = { ceilingM: track.ceilingM, ...track.flight, ...launch, dt: 0.001 };
    const a = paper(c.entry, options), b = paper(c.entry, options);
    const js = fly(a.b, { sheet: a, ...settings }), rs = flyRust(b, settings, true);
    let apart = js.length === rs.points ? 0 : Infinity;
    for (let i = 0; i < Math.min(js.length, rs.points); i++)
      for (let k = 0; k < 3; k++) apart = Math.max(apart, Math.abs(js[i].pos[k] - rs.path[3 * i + k]));
    flights++;
    if (apart === 0) exact++;
    worstPath = Math.max(worstPath, apart);
  }
  worstScore = Math.max(worstScore, Math.abs(evaluateTrack(c.entry, track.id, { quick: true }).score - evaluateRust(c.entry, track.id).score));
}
console.log(`${designs} planes, ${flights} practice flights: ${exact} identical, largest position difference ${worstPath.toExponential(1)} m`);
console.log(`largest track score difference ${worstScore.toFixed(1)} points on practice throws`);
