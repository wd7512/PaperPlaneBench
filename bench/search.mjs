// Non-model baselines with the same proposal budget, development evaluator and selection rule
// as the model arms. Validity checks are free. Every flight evaluation counts as one proposal.
import { isDeepStrictEqual } from "node:util";
import { compileSubmission, extractJson } from "./schema.js";
import { judgeSubmission, stockFor } from "./judge.js";
import { loadSystemPrompt } from "./runner.js";
import { rng } from "../sim/sheet.js";

export const STRATEGIES = ["random", "local"];

// Search space over the relative primitives in the prompt.
export const RANGES = {
  noseDepth: [60, 140], noseInset: [0, 10], tuck: [0.05, 0.35], sweepTail: [15, 95],
  keelHeight: [12, 45], keelNoseFrac: [0, 1], dihedral: [-5, 20],
  wingletSpan: [0.6, 0.95], wingletAngle: [40, 90],
  camber: [-3, 5], reflex: [-2, 6], washout: [-8, 8],
};
export const TOGGLE_ODDS = { useNose: 0.9, useTuck: 0.3, useSweep: 0.8, useWinglet: 0.4, sealed: 0.5 };
export const MAX_TRIES = 500;

const round = (x) => Math.round(x * 10) / 10;
const clip = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x));

export function toDesign(p, name) {
  const folds = [];
  if (p.useNose) folds.push({ type: "nose_corner", depth_mm: round(p.noseDepth), inset_mm: round(p.noseInset), angle_deg: 180 });
  if (p.useTuck) folds.push({ type: "nose_tuck", fraction: Math.round(p.tuck * 1000) / 1000, angle_deg: 180 });
  if (p.useSweep) folds.push({ type: "wing_sweep", tail_x_mm: round(p.sweepTail), angle_deg: 180 });
  folds.push({
    type: "keel", height_mm: round(p.keelHeight),
    nose_height_mm: round(p.keelHeight * p.keelNoseFrac), dihedral_deg: round(p.dihedral),
  });
  if (p.useWinglet) folds.push({ type: "winglet", span_pct: Math.round(p.wingletSpan * 100) / 100, angle_deg: round(p.wingletAngle) });
  return {
    name, landscape: false,
    shaping: { camber: round(p.camber), reflex: round(p.reflex), washout_deg: round(p.washout), sealed: p.sealed },
    folds,
  };
}

// The design in the prompt's "Example JSON" section.
export function examplePlane() {
  const text = loadSystemPrompt();
  return extractJson(text.slice(text.indexOf("## Example JSON")));
}

// The search parameters of a design, the reverse of toDesign. Throws if the design is outside the
// search space, so that no method is given a plane that only some of them can express.
export function designParams(design) {
  const outside = (why) => Error(`${design.name ?? "Design"} is outside the search space: ${why}`);
  // Unused primitives keep mid-range values so that a mutation can switch them on.
  const p = Object.fromEntries(Object.entries(RANGES).map(([k, [lo, hi]]) => [k, (lo + hi) / 2]));
  Object.assign(p, { useNose: false, useTuck: false, useSweep: false, useWinglet: false });
  for (const f of design.folds ?? []) {
    if (f.type === "nose_corner") Object.assign(p, { useNose: true, noseDepth: f.depth_mm, noseInset: f.inset_mm ?? 0 });
    else if (f.type === "nose_tuck") Object.assign(p, { useTuck: true, tuck: f.fraction });
    else if (f.type === "wing_sweep") Object.assign(p, { useSweep: true, sweepTail: f.tail_x_mm });
    else if (f.type === "keel") Object.assign(p, { keelHeight: f.height_mm, keelNoseFrac: f.nose_height_mm / f.height_mm, dihedral: f.dihedral_deg });
    else if (f.type === "winglet") Object.assign(p, { useWinglet: true, wingletSpan: f.span_pct, wingletAngle: f.angle_deg });
    else throw outside(`fold ${f.type}`);
  }
  const s = design.shaping ?? {};
  Object.assign(p, { camber: s.camber ?? 0, reflex: s.reflex ?? 0, washout: s.washout_deg ?? 0, sealed: Boolean(s.sealed) });
  for (const [k, [lo, hi]] of Object.entries(RANGES)) if (!(p[k] >= lo && p[k] <= hi)) throw outside(`${k} must be in ${lo}..${hi}`);
  // Anything the parameters cannot hold (another fold order, finer numbers) changes the folded plane.
  const folded = (d) => { const c = compileSubmission(d); return c.ok ? [c.entry.actions, c.entry.shaping] : null; };
  const given = folded(design);
  if (!given) throw Error(`${design.name ?? "Design"} is not a valid plane`);
  if (!isDeepStrictEqual(folded(toDesign(p, "starter")), given)) throw outside("its folds cannot be rebuilt from the parameters");
  return p;
}

// Parameters of the prompt example.
export const exampleParams = () => designParams(examplePlane());

export function sampleParams(random) {
  const p = {};
  for (const [k, r] of Object.entries(RANGES)) p[k] = r[0] + random() * (r[1] - r[0]);
  for (const [k, odds] of Object.entries(TOGGLE_ODDS)) p[k] = random() < odds;
  return p;
}

function gaussian(random) {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

export function mutateParams(base, random) {
  const p = { ...base };
  for (const [k, r] of Object.entries(RANGES))
    if (random() < 0.5) p[k] = clip(p[k] + gaussian(random) * 0.1 * (r[1] - r[0]), r);
  for (const k of Object.keys(TOGGLE_ODDS)) if (random() < 0.1) p[k] = !p[k];
  return p;
}

// Draw until the design passes the validator, or return the last attempt.
function propose(make, microns, name) {
  let design;
  for (let i = 0; i < MAX_TRIES; i++) {
    const params = make();
    design = toDesign(params, name);
    if (compileSubmission(design, { microns }).ok) return { params, design };
  }
  return { params: null, design };
}

export function runSearch({ strategy, tracks, turns, seed }) {
  if (!STRATEGIES.includes(strategy) || !Number.isSafeInteger(turns) || turns < 1 || !Number.isSafeInteger(seed))
    throw Error("Invalid search settings");
  const microns = stockFor(tracks);
  const model = `${strategy}-search`;
  const random = rng(seed);
  const history = [];
  let best = null, bestParams = null, selectedTurn, validTurns = 0;
  for (let turn = 1; turn <= turns; turn++) {
    const name = `${model} #${turn}`;
    const { params, design } = strategy === "random" ? propose(() => sampleParams(random), microns, name)
      : turn === 1 ? { params: exampleParams(), design: toDesign(exampleParams(), name) } // the unchanged example
      : propose(() => mutateParams(bestParams ?? exampleParams(), random), microns, name);
    const reply = JSON.stringify(design);
    const res = judgeSubmission(reply, { tracks, meta: { model }, quick: true });
    if (res.ok) validTurns++;
    history.push({ turn, reply, feedback: res.feedback, tracks: res.tracks, ok: res.ok, code: res.code || null,
      compositeScore: res.compositeScore, name: res.entry?.name || null });
    if (!best || res.compositeScore > best.compositeScore || (!best.ok && res.ok)) {
      best = res;
      selectedTurn = turn;
      if (res.ok) bestParams = params;
    }
  }
  const finalRaw = history[selectedTurn - 1].reply;
  return {
    model, provider: "search", mode: `${model}-${turns}`, seed, selectedTurn, finalRaw, turns,
    validRate: +((validTurns / turns) * 100).toFixed(1), history,
    ...judgeSubmission(finalRaw, { tracks, meta: { model } }),
  };
}
