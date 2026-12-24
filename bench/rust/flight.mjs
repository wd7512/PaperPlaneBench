// fly() as the judge imports it: flown in Rust when available, else by sim/panelFlight.js. The path holds what the judge reads:
// t, pos, flex and ceilingHit. Attitude, speed and clearance are not returned, so anything that
// draws or replays a flight should use the JavaScript version. Anything the port does not cover
// (no sheet, the legacy model) is passed on to JavaScript.
import { AERO } from "../../sim/paper.js";
import { fly as flyJs } from "../../sim/panelFlight.js";
import { call } from "./wasm.mjs";

// The plane does not change between launches, so it is packed once per sheet.
const packed = new WeakMap();
function pack(sheet) {
  const { b, params, loads, patch, modes, M, K, drag, contact, qCrit, rest, added, coords } = sheet;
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
  return Float64Array.from(out);
}

export function fly(b, options = {}) {
  const { speed = 8, angle = 8, offset = 4, wind = 0, bank = 0, height = 1.6, dt = 0.005, maxTime = 10,
    ceilingM = Infinity, restitution = 0.2, friction = 0.3, sheet = null } = options;
  if (!call || !sheet?.params.realistic || sheet.params.legacy || Array.isArray(wind)) return flyJs(b, options);
  let plane = packed.get(sheet);
  if (!plane) packed.set(sheet, (plane = pack(sheet)));
  const read = call("run_flight",
    [speed, angle, offset, wind, bank, height, dt, maxTime, ceilingM, restitution, friction, sheet.zeroLift ?? 0], plane);
  const status = read(0, 1)[0];
  if (status === 1) throw Error("Non-finite trajectory");
  if (status === 2) throw Error(`No touchdown in ${maxTime} s`);
  const points = read(1, 1)[0], n = sheet.modes.length, width = 5 + n;
  const data = Float64Array.from(read(2, points * width));
  return Array.from({ length: points }, (_, i) => {
    const at = i * width;
    const point = { t: data[at], pos: [data[at + 1], data[at + 2], data[at + 3]], flex: data.subarray(at + 5, at + width) };
    if (data[at + 4]) point.ceilingHit = true;
    return point;
  });
}
