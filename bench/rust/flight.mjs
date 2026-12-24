// JavaScript side of the Rust flight loop. `flyRust` takes the same sheet and launch settings as
// fly() in sim/panelFlight.js and returns what the judge reads from a path.
// Build first: see bench/rust/README.md
import fs from "node:fs";
import { AERO } from "../../sim/paper.js";

const wasmFile = new URL("./target/wasm32-unknown-unknown/release/ppb_flight.wasm", import.meta.url);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmFile));
const { input, run, memory } = instance.exports;

// The plane does not change between launches, so it is packed once per sheet.
const packed = new WeakMap();
function pack(sheet) {
  const { b, params, loads, patch, modes, M, K, drag, contact, qCrit, rest, added, coords, tips } = sheet;
  if (!params.realistic || params.legacy) throw Error("The Rust prototype covers the realistic model only");
  const n = modes.length, wing = patch.filter((p) => p.lattice);
  const latticeRow = new Map(wing.map((p, i) => [p, i]));
  const out = [n, patch.length, wing.length, coords.length, b.mass, ...b.I.flat(), ...b.inv.flat(), ...added.flat(),
    b.ar, b.spans[1], b.area / b.spans[1], params.gain ?? AERO.gain, params.cd ?? AERO.cd, params.shift ?? AERO.shift,
    ...M.flat(), ...K.flat(), ...drag, ...contact, ...qCrit, ...modes.map((m) => +(m.type === "twist")), ...rest];
  const columns = [(p) => p.r[0], (p) => p.r[1], (p) => p.r[2], (p) => p.n[0], (p) => p.n[1], (p) => p.n[2],
    (p) => p.a, (p) => p.wake, (p) => p.bluntDrag, (p) => p.fore, (p) => latticeRow.get(p) ?? -1];
  for (const get of columns) for (const p of patch) out.push(get(p));
  for (const key of ["B", "X", "Y"]) for (let i = 0; i < n; i++) for (const p of patch) out.push(p[key][i]);
  // Lattice influence by columns. Rows are in wing-patch order, the order the patches appear in.
  for (let j = 0; j < wing.length; j++) for (let k = 0; k < wing.length; k++) out.push(loads.G[k][j]);
  for (const c of coords) out.push(...c.r, c.skin, ...c.B);
  for (const t of tips) out.push(...t.B);
  return Float64Array.from(out);
}

export function flyRust(sheet, { speed = 8, angle = 8, offset = 4, wind = 0, bank = 0, height = 1.6,
  dt = 0.005, maxTime = 10, ceilingM = Infinity, restitution = 0.2, friction = 0.3 } = {}, keepPath = false) {
  let plane = packed.get(sheet);
  if (!plane) packed.set(sheet, (plane = pack(sheet)));
  const launch = [speed, angle, offset, wind, bank, height, dt, maxTime, ceilingM, restitution, friction, sheet.zeroLift ?? 0];
  const at = input(launch.length + plane.length) >>> 0;
  const buffer = new Float64Array(memory.buffer, at, launch.length + plane.length);
  buffer.set(launch);
  buffer.set(plane, launch.length);
  const ptr = run() >>> 0;
  const head = new Float64Array(memory.buffer, ptr, 1);
  if (head[0] === 1) throw Error("Non-finite trajectory");
  if (head[0] === 2) throw Error(`No touchdown in ${maxTime} s`);
  const [, x, y, t, hit, peakH, maxBendRad, maxTipMm, points] = new Float64Array(memory.buffer, ptr, 9);
  return { x, y, t, hitCeiling: hit === 1, peakH, maxBendRad, maxTipMm, points,
    ...(keepPath ? { path: Float64Array.from(new Float64Array(memory.buffer, ptr + 72, 3 * points)) } : {}) };
}
