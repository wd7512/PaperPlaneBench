// `influence` as the simulator imports it: solved in Rust when available, else by sim/vlm.js.
import { influence as influenceJs } from "../../sim/vlm.js";
import { call } from "./wasm.mjs";

export function influence(patches) {
  if (!call) return influenceJs(patches);
  const input = [patches.length];
  for (const p of patches) {
    input.push(p.r[0], p.r[1], p.r[2], p.n[0], p.n[1], p.n[2], p.a, p.polys.length);
    for (const t of p.polys) for (const q of t) input.push(q[0], q[1], q[2]);
  }
  const read = call("run_lattice", input);
  const m = read(0, 1)[0];
  if (!m) return null;
  const [, symmetric, cla, area] = read(0, 4);
  const wing = Array.from(read(4, m));
  const G = wing.map((_, i) => Float64Array.from(read(4 + m + i * m, m)));
  return { wing, G, symmetric: symmetric === 1, cla, area };
}
