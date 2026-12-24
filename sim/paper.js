// Reduced plate dynamics in aircraft axes x forward, y right, z down.
// Generalised coordinates are slopes in radians. All calculations in SI.
import { airframe, geometry, cross, sub, dot, mul } from "./airframe.js";
import { replay } from "./sheet.js";
import { panels } from "./model.js";
import { influence } from "#lattice"; // Rust if built, else ./vlm.js. See bench/rust.
const rad = Math.PI / 180;
export const stock = {
  microns: 102,
  grain: 0,
  friction: 0.4,
  age: 30,
  press: 0.8,
  stiffness: 1,
  humidity: 0.45,
};
// One calibration for every track. Tracks differ only in paper, payload, launch and ceiling.
// gain scales the attached-flow lift slope, cd is the parasitic drag coefficient added to laminar
// skin friction, and shift moves the attached pressure resultant forward (fraction of mean chord).
// Since v4.2 wing lift comes from a per-design vortex lattice (sim/vlm.js), which places it where
// potential flow puts it, so shift is 0. gain is 1 because measured flat-plate lift slopes at
// Re ~1e5 match ideal theory at AR 2-3 (Ananda, Sukumar & Selig 2015). See bench/validation.
export const AERO = { gain: 1, cd: 0.014, shift: 0 };
// One lattice solve per design geometry; throws of the same plane reuse it.
const lattices = new WeakMap();
function lattice(design, b, key) {
  let byKey = lattices.get(design);
  if (!byKey) lattices.set(design, (byKey = new Map()));
  if (!byKey.has(key)) byKey.set(key, influence(b.patches));
  return byKey.get(key);
}
// Smoothstep from 0 at a to 1 at b. Keeps the model continuous in the design parameters.
const smooth = (x, a, b) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Dunavant degree-6 rule in barycentric orbits: exact for the sextic camber-mode integrand,
// so mirror-image halves that are triangulated differently integrate to the same mass.
const DUNAVANT6 = [
  [0.116786275726379, [0.501426509658179, 0.24928674517091, 0.24928674517091]],
  [0.050844906370207, [0.873821971016996, 0.063089014491502, 0.063089014491502]],
  [0.082851075618374, [0.053145049844817, 0.310352451033784, 0.636502499121399]],
].flatMap(([w, [a, b, c]]) => {
  const perms = a === b || b === c
    ? [[a, b, c], [b, c, a], [c, a, b]]
    : [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
  return perms.map((l) => [w, l]);
});
const zeros = (n) => Array(n).fill(0);
const matrix = (n) => Array.from({ length: n }, () => zeros(n));
// circ[k] = lattice row of wing patch k dotted with the bound strengths. Four rows at a time keeps
// the processor busy; each row is still added up in order, so results are exactly the same.
function circulation(G, bound, circ) {
  const m = bound.length;
  let k = 0;
  for (; k + 3 < m; k += 4) {
    const a = G[k], b = G[k + 1], c = G[k + 2], d = G[k + 3];
    let s = 0, t = 0, u = 0, v = 0;
    for (let j = 0; j < m; j++) {
      const x = bound[j];
      s += a[j] * x;
      t += b[j] * x;
      u += c[j] * x;
      v += d[j] * x;
    }
    circ[k] = s;
    circ[k + 1] = t;
    circ[k + 2] = u;
    circ[k + 3] = v;
  }
  for (; k < m; k++) {
    let s = 0;
    for (let j = 0; j < m; j++) s += G[k][j] * bound[j];
    circ[k] = s;
  }
}
const sum = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
function outer(A, v, scale) {
  for (let i = 0; i < v.length; i++)
    for (let j = 0; j < v.length; j++) A[i][j] += scale * v[i] * v[j];
}
// Cholesky solve for the implicit structural velocity step.
function solve(A, b) {
  const n = b.length,
    x = b.slice();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let v = A[i][j];
      for (let k = 0; k < j; k++) v -= A[i][k] * A[j][k];
      A[i][j] = i === j ? Math.sqrt(v) : v / A[j][j];
    }
    for (let j = 0; j < i; j++) x[i] -= A[i][j] * x[j];
    x[i] /= A[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) x[i] -= A[j][i] * x[j];
    x[i] /= A[i][i];
  }
  return x;
}
// Recover the grain vector after each rigid fold from sheet coordinates.
function materials(design, b) {
  const uv = design.d
    ? panels(design.d).map((f) => f.material)
    : replay(design.actions, design.landscape)
        .at(-1)
        .map((poly) => poly.map((p) => p.slice(3)));
  return geometry(design)
    .map((poly, i) => {
      const pts = poly.map((p) => sub(p, b.cg)),
        s = uv[i];
      for (let j = 2; j < s.length; j++) {
        const u = s[1][0] - s[0][0],
          v = s[1][1] - s[0][1],
          w = s[j][0] - s[0][0],
          z = s[j][1] - s[0][1],
          det = u * z - w * v;
        if (Math.abs(det) < 1e-15) continue;
        const a = sub(pts[1], pts[0]),
          c = sub(pts[j], pts[0]);
        const dir = a.map((x, k) => (c[k] * u - x * w) / det);
        const across = a.map((x, k) => (x * z - c[k] * v) / det);
        const normal = mul(cross(a, c), 1 / Math.abs(det));
        const edges = pts.map((p, k) =>
          cross(normal, sub(pts[(k + 1) % pts.length], p)),
        );
        return { pts, dir, across, normal, edges };
      }
    })
    .filter(Boolean);
}
function layers(mats, r) {
  return mats.filter(
    (m) =>
      Math.abs(dot(m.normal, sub(r, m.pts[0]))) < 1e-7 &&
      m.edges.every((e, j) => dot(e, sub(r, m.pts[j])) >= -1e-12),
  );
}
// Clip a material polygon to side * y >= distance.
function half(pts, side, distance = 0) {
  const out = [];
  for (let j = 0; j < pts.length; j++) {
    const a = pts[j],
      b = pts[(j + 1) % pts.length],
      u = a[1] * side - distance,
      v = b[1] * side - distance;
    if (u >= 0) out.push(a);
    if (u * v < 0) out.push(a.map((x, i) => x + ((b[i] - x) * u) / (u - v)));
  }
  return out;
}
function materialArea(pts) {
  let a = 0;
  for (let j = 2; j < pts.length; j++)
    a += Math.hypot(...cross(sub(pts[j - 1], pts[0]), sub(pts[j], pts[0]))) / 2;
  return a;
}
export function paper(design, options = {}, clamped = false, cell = 0.025) {
  const params = { ...stock, ...options };
  if (params.legacy) params.microns = 100;
  const real = Boolean(params.realistic);
  if (real) params.refined = true;
  const gsm = real
    ? (params.gsm ?? 80 * (params.microns / 102))
    : (params.gsm ?? 80);
  const rhoS = gsm / 1000;
  const rhScale = real
    ? Math.max(0.45, Math.min(1.25, 1 - 0.55 * (params.humidity - 0.45)))
    : 1;
  const b = airframe(design, cell, gsm, params.payload),
    L = b.spans[1] / 2,
    C = Math.max(0.05, b.spans[0]),
    mac = b.area / b.spans[1];
  const mats = materials(design, b);
  const t = params.microns * 1e-6,
    D = 0.00025 * (t / 0.0001) ** 3 * params.stiffness * rhScale;
  const modes = [];
  for (const side of [-1, 1]) {
    modes.push({ side, type: "bend" }, { side, type: "twist" });
    if (real) modes.push({ side, type: "camber" });
    const bends = [];
    for (const a of design.actions ?? []) {
      if (a.type === "keel") {
        bends.push({
          angle: a.angle,
          offset: a.height * Math.cos(86 * rad),
        });
      } else if (a.n && a.n[0] * side > 0.99999 && Math.abs(a.angle) < 180) {
        bends.push(a);
      }
    }
    if (design.d) bends.push({ angle: design.d[2], offset: 0.004 });
    for (const a of bends) {
      const at = a.offset - side * b.cg[1];
      if (at >= 0 && at < L - 0.002)
        modes.push({ side, type: "crease", at, angle: a.angle * rad });
    }
  }
  const n = modes.length;
  const rest = modes.map((m) =>
    m.type === "crease"
      ? m.angle *
        (0.035 + 0.14 * (1 - params.press) + 0.017 * Math.log1p(params.age))
      : 0,
  );
  const basis = (p, axis = 0) =>
    modes.map(({ side, type, at }) => {
      const y = p[1] * side,
        x = p[0];
      if (y <= 0) return 0;
      if (type === "crease")
        return y <= at ? 0 : axis === 1 ? 0 : axis === 2 ? side : y - at;
      if (type === "bend")
        return axis === 1 ? 0 : axis === 2 ? (side * y) / L : (y * y) / (2 * L);
      if (type === "camber")
        return axis === 1
          ? (x * y) / (C * L)
          : axis === 2
            ? (side * x * x) / (2 * C * L)
            : (x * x * y) / (2 * C * L);
      return axis === 1 ? y / L : axis === 2 ? (side * x) / L : (x * y) / L;
    });
  const loads = real && !params.uniformLift
    ? lattice(design, b, `${cell}|${JSON.stringify(params.payload ?? null)}`)
    : null;
  // Body pitch at which the wing's chord line (unshaped) carries no attached lift. Launch attitudes
  // are measured from here, as a thrower lines the plane up by its wings, not by its keel fold.
  let zeroLift = 0;
  if (loads) {
    // Vertical lift at body pitch a is sum_ij nz_i a_i G_ij (cos a nx_j + sin a nz_j).
    let sx = 0, sz = 0;
    loads.wing.forEach((i, k) => {
      const P = b.patches[i];
      loads.wing.forEach((j, l) => {
        const w = P.n[2] * P.a * loads.G[k][l];
        sx += w * b.patches[j].n[0];
        sz += w * b.patches[j].n[2];
      });
    });
    if (sz) zeroLift = Math.atan(-sx / sz);
  }
  const wingIndex = new Map(loads?.wing.map((i, k) => [i, k]) ?? []);
  const patch = b.patches.map((p, index) => {
    const sheets = layers(mats, p.r);
    const count = Math.max(1, sheets.length);
    const fiber = sheets.map((m) => (params.grain ? m.across : m.dir));
    return {
      ...p,
      count,
      fiber,
      thickness: t * count,
      pressure: 0,
      wake: 1,
      bluntDrag: 0,
      // True on wing patches, which have a row in the lattice influence matrix.
      lattice: wingIndex.has(index),
    };
  });
  // Scratch for the two-pass flow: per-patch local flow, and the lattice's bound strengths.
  const local = patch.map(() => ({}));
  const latticeIndex = patch.map((p, i) => wingIndex.get(i) ?? -1);
  const bound = new Float64Array(loads?.wing.length ?? 0);
  const circulations = new Float64Array(bound.length);
  // Integrate mass and kinetic energy over all layers using material triangles.
  const split = params.legacy
    ? mats
    : mats
        .flatMap((m) =>
          [-1, 1].map((side) => ({ ...m, side, pts: half(m.pts, side) })),
        )
        .filter((m) => m.pts.length >= 3);
  // Split on each slope discontinuity before integrating the quadratic modes.
  const pieces = params.refined
    ? split.flatMap(({ pts, side }) => {
        const hinges = modes
          .filter((m) => m.type === "crease" && m.side === side)
          .map((m) => m.at);
        return hinges
          .reduce(
            (list, at) =>
              list
                .flatMap((p) => [half(p, side, at), half(p, -side, -at)])
                .filter((p) => p.length >= 3),
            [pts],
          )
          .map((pts) => ({ pts }));
      })
    : split;
  const samples = [];
  for (const { pts } of pieces)
    for (let j = 2; j < pts.length; j++) {
      const tri = [pts[0], pts[j - 1], pts[j]];
      const mass =
        (rhoS *
          Math.hypot(...cross(sub(tri[1], tri[0]), sub(tri[2], tri[0])))) /
        6;
      if (!mass) continue;
      if (params.refined) {
        for (const [w, l] of DUNAVANT6) {
          const p = [0, 1, 2].map((i) => l[0] * tri[0][i] + l[1] * tri[1][i] + l[2] * tri[2][i]);
          samples.push({ p, mass: mass * 3 * w, B: basis(p), R: [1, p[0], p[1]] });
        }
        continue;
      }
      for (const a of tri) {
        const p = a.map(
          (v, k) => v * 0.5 + (tri[0][k] + tri[1][k] + tri[2][k]) / 6,
        );
        samples.push({ p, mass, B: basis(p), R: [1, p[0], p[1]] });
      }
    }
  // Remove rigid translation and pitch/roll components for free flight.
  const G = matrix(3);
  for (const s of samples) outer(G, s.R, s.mass);
  const proj = modes.map((m, i) =>
    clamped
      ? zeros(3)
      : solve(
          G.map((r) => r.slice()),
          [0, 1, 2].map((j) =>
            samples.reduce((a, s) => a + s.mass * s.R[j] * s.B[i], 0),
          ),
        ),
  );
  const shape = (p, axis = 0) =>
    basis(p, axis).map(
      (v, i) =>
        v -
        (axis
          ? proj[i][axis]
          : proj[i][0] + p[0] * proj[i][1] + p[1] * proj[i][2]),
    );
  const M = matrix(n),
    K = matrix(n),
    drag = zeros(n),
    weight = zeros(n),
    contact = zeros(n);
  for (const s of samples) {
    const B = shape(s.p);
    outer(M, B, s.mass);
    for (let i = 0; i < n; i++) weight[i] += 9.81 * s.mass * B[i];
  }
  // Plate estimate from measured in-plane copy-paper properties (see docs/Flex-search.md).
  // Integrate on the material, avoiding layer counts inferred from patch centres.
  if (!params.legacy) {
    const Em = 6.82e9,
      Ec = 3.16e9,
      Gmc = 1.95e9,
      nu = 0.156;
    const factor = (t ** 3 * params.stiffness * rhScale) / 12;
    const Dm = (Em * factor) / (1 - (nu ** 2 * Ec) / Em),
      Dc = (Dm * Ec) / Em;
    for (const { pts, dir, across, side } of split) {
      const f = params.grain ? across : dir,
        g = params.grain ? dir : across;
      const area = materialArea(pts);
      if (!area) continue;
      // Area-weighted centroid for spatially varying camber curvature.
      let xc = 0,
        yc = 0;
      if (real) {
        let aSum = 0;
        for (let j = 2; j < pts.length; j++) {
          const triA =
            Math.hypot(
              ...cross(sub(pts[j - 1], pts[0]), sub(pts[j], pts[0])),
            ) / 2;
          xc += (triA * (pts[0][0] + pts[j - 1][0] + pts[j][0])) / 3;
          yc += (triA * (pts[0][1] + pts[j - 1][1] + pts[j][1])) / 3;
          aSum += triA;
        }
        if (aSum > 0) {
          xc /= aSum;
          yc = (yc / aSum) * side;
        }
      }
      // Estimate cumulative hinge length through every layer in a 2 mm band.
      modes.forEach((m, i) => {
        if (m.type !== "crease" || m.side !== side) return;
        const width = 0.001;
        const strip = half(half(pts, side, m.at - width), -side, -m.at - width);
        const length = materialArea(strip) / (width + Math.min(m.at, width));
        // Project orthotropic plate rigidity normal to a longitudinal crease.
        const u = f[1] ** 2,
          v = g[1] ** 2;
        const transverse =
          (Dm * u * u + Dc * v * v + (2 * nu * Dc + 4 * factor * Gmc) * u * v) /
          Math.max(1e-12, (u + v) ** 2);
        const hinge = params.refined ? transverse : D;
        const creaseFactor = real
          ? 0.24 + 0.22 * params.press
          : 0.65 + 0.65 * params.press;
        K[i][i] += ((length * hinge) / 0.005) * creaseFactor;
      });
      const curvature = (u, v) =>
        modes.map((m) =>
          m.side !== side
            ? 0
            : m.type === "bend"
              ? (u[1] * v[1]) / L
              : m.type === "twist"
                ? (side * (u[0] * v[1] + v[0] * u[1])) / L
                : m.type === "camber"
                  ? (u[0] * v[0] * yc +
                      side * (u[0] * v[1] + v[0] * u[1]) * xc) /
                    (C * L)
                  : 0,
        );
      const md = curvature(f, f),
        cd = curvature(g, g);
      outer(K, md, area * (Dm - nu * Dc));
      outer(K, cd, area * Dc * (1 - nu));
      outer(
        K,
        md.map((x, i) => x + cd[i]),
        area * nu * Dc,
      );
      outer(K, curvature(f, g), area * 4 * factor * Gmc);
    }
  }
  const strips = new Map();
  for (const p of patch) {
    p.B = shape(p.r);
    p.X = shape(p.r, 1);
    p.Y = shape(p.r, 2);
    const key = Math.floor(p.r[1] / cell);
    if (!strips.has(key)) strips.set(key, []);
    strips.get(key).push(p);
    const side = Math.sign(p.r[1]),
      a = p.a;
    const bend = modes.map((m) =>
      m.side === side && m.type === "bend" ? 1 / L : 0,
    );
    const twist = modes.map((m) =>
      m.side === side && m.type === "twist" ? side / L : 0,
    );
    // Orthotropic bending energy along material axes plus twisting curvature.
    if (params.legacy)
      for (const f of p.fiber.length ? p.fiber : [[1, 0, 0]]) {
        const theta = Math.atan2(f[1], f[0]),
          s = Math.sin(theta),
          c = Math.cos(theta);
        outer(
          K,
          bend.map((v, i) => v * s * s + 2 * s * c * twist[i]),
          D * a * 1.6,
        );
        outer(
          K,
          bend.map((v, i) => v * c * c - 2 * s * c * twist[i]),
          D * a * 0.65,
        );
        outer(
          K,
          bend.map((v, i) => v * s * c + (c * c - s * s) * twist[i]),
          D * a * 1.5,
        );
      }
    for (let i = 0; i < n; i++) {
      const m = modes[i];
      if (m.side !== side) continue;
      const dist = Math.abs(p.r[1]) - (m.at || 0);
      if (params.legacy && m.type === "crease" && Math.abs(dist) < 0.013)
        K[i][i] +=
          (((a / 0.026) * D) / 0.005) * p.count * (0.65 + 0.65 * params.press);
      if (dist > 0) contact[i] += a * (p.count - 1) * t * 130 * params.friction;
    }
  }
  // Chordwise position in each spanwise strip, about -1 at the trailing edge and +1 at the
  // leading edge. The area-weighted spread keeps sliver patches from moving the scale.
  for (const row of strips.values()) {
    const A = row.reduce((s, p) => s + p.a, 0),
      center = row.reduce((s, p) => s + p.a * p.r[0], 0) / A,
      spread = row.reduce((s, p) => s + p.a * (p.r[0] - center) ** 2, 0) / A;
    const extent = Math.max(0.005, Math.sqrt(3 * spread));
    for (const p of row) p.fore = (p.r[0] - center) / extent;
  }
  // Realistic additions: air added mass, blunt leading-edge thickness drag, leeward wake shielding,
  // plus optional hand-shaping (finger-curved airfoil camber, trailing-edge reflex, and Guinness-legal sealed keel).
  const qCrit = modes.map(() => 0.21);
  const added = real ? matrix(6) : null;
  const shaping = real && design.shaping ? design.shaping : null;
  if (real) {
    const wEff = Math.min(b.spans[1] / 2, mac, 0.055);
    const mAddArea = (Math.PI / 4) * 1.225 * wEff;
    const avgCount = [0, 0];
    const sideArea = [0, 0];
    const camberRad = (shaping?.camber ?? 0) * rad;
    const reflexRad = (shaping?.reflex ?? 0) * rad;
    const washoutRad = (shaping?.washout ?? shaping?.washout_deg ?? 0) * rad;
    const sealed = Boolean(shaping?.sealed);
    const halfSpan = Math.max(0.02, (b.spans?.[1] || 0.14) * 0.5);
    for (const p of patch) {
      // Apply smooth finger-curved airfoil camber, trailing-edge reflex, & spanwise washout twist to
      // wing patches, fading out on steep (keel) faces and near the centreline.
      const wingWeight = smooth(Math.abs(p.n[2]), 0.4, 0.6) * smooth(Math.abs(p.r[1]), 0.004, 0.012);
      if ((camberRad || reflexRad || washoutRad) && wingWeight > 0) {
        const tRef = Math.max(0, (-0.25 - p.fore) / 0.75);
        const spanFrac = Math.min(1, Math.abs(p.r[1]) / halfSpan);
        // Positive camber arches mid-chord up; positive reflex curls TE up; positive washout twists wingtips nose-down.
        const slopeX = wingWeight * (camberRad * (p.fore - 0.35) - reflexRad * tRef * tRef - washoutRad * spanFrac);
        const nx = p.n[0] + slopeX * p.n[2];
        const len = Math.hypot(nx, p.n[1], p.n[2]);
        p.n = [nx / len, p.n[1] / len, p.n[2] / len];
      }
      outer(M, p.B, mAddArea * p.a * p.n[2] * p.n[2]);
      const si = p.r[1] >= 0 ? 1 : 0;
      avgCount[si] += p.a * p.count;
      sideArea[si] += p.a;
      const edgeThick = p.thickness / Math.max(0.04, mac);
      // Blunt multi-layer leading edge form drag + unlocked trailing-layer gap drag.
      // A Guinness-legal 30 mm tape strip sealing the keel cuts gap/cavity drag by 45%.
      p.bluntDrag =
        (1.8 * edgeThick * smooth(p.fore, 0.25, 0.45) +
          0.35 * ((p.count - 1) * t) / Math.max(0.04, mac)) *
        (sealed ? 0.55 : 1);
      // Wake shielding behind forward keels or thick folded stacks. Smooth windows and a size
      // weight (full strength from 1 cm^2) keep slivers and tiny moves from switching it on or off.
      let shield = 0;
      for (const q of patch) {
        if (q === p) continue;
        const dx = q.r[0] - p.r[0];
        const reach = smooth(dx, 0.005, 0.015) * (1 - smooth(dx, 0.14, 0.18));
        if (!reach) continue;
        const near = (1 - smooth(Math.abs(q.r[1] - p.r[1]), 0.018, 0.026)) *
          (1 - smooth(Math.abs(q.r[2] - p.r[2]), 0.02, 0.03));
        const blocks = Math.max(smooth(Math.abs(q.n[0]), 0.15, 0.35), q.count >= 4 ? 1 : 0);
        const size = Math.min(1, q.a / 1e-4);
        shield = Math.max(shield, 0.28 * Math.exp(-dx / 0.1) * reach * near * blocks * size);
      }
      p.wake = 1 - shield;
    }
    // Strip-theory added air mass for the rigid body, consistent with the flex modes above:
    // each patch carries mAddArea * a of air moving with its normal velocity n . (v + w x r).
    for (const p of patch) {
      const g = [...p.n, ...cross(p.r, p.n)];
      outer(added, g, mAddArea * p.a);
    }
    if (sealed) {
      // Sealed center keel locks left/right spine walls together (+45% bend/crease rigidity).
      for (let i = 0; i < n; i++) {
        if (modes[i].type === "bend" || modes[i].type === "crease") {
          for (let j = 0; j < n; j++) K[i][j] *= 1.45;
        }
      }
      // Re-symmetrize K cleanly
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) K[i][j] = K[j][i] = 0.5 * (K[i][j] + K[j][i]);
    }
    modes.forEach((m, i) => {
      const si = m.side > 0 ? 1 : 0;
      const layersMean = sideArea[si] > 0 ? avgCount[si] / sideArea[si] : 1;
      const tScale = t / 0.0001;
      if (m.type === "crease") qCrit[i] = 0.18;
      else if (m.type === "twist") qCrit[i] = 0.28 * tScale;
      else qCrit[i] = (0.16 + 0.05 * Math.min(4, layersMean)) * tScale;
    });
  }
  for (let i = 0; i < n; i++) {
    M[i][i] += 1e-9;
    K[i][i] += D * 0.25;
    drag[i] = 0.2 * Math.sqrt(M[i][i] * K[i][i]);
  }
  const q = rest.slice(),
    v = zeros(n),
    slip = rest.slice(),
    set = rest.slice();
  const bend = (p, Q = q) => sum(shape(p), Q);
  const points = new Map();
  for (const p of patch)
    for (const r of p.polys.flat()) {
      const key = r.map((x) => x.toFixed(8)).join();
      if (!points.has(key) || points.get(key).skin < p.thickness / 2)
        points.set(key, { r, B: shape(r), skin: p.thickness / 2 });
    }
  const coords = Array.from(points.values());
  const tips = [-1, 1].map((side) => {
    const r = b.points.reduce((a, r) => (side * r[1] > side * a[1] ? r : a));
    return { r, B: shape(r) };
  });
  // Implicit midpoint rule: an implicit Euler solve over half the step gives the midpoint
  // velocity, then q and v are advanced to the end of the step. It is second order and adds no
  // numerical damping, so flex vibrations do not depend on the step size.
  function step(force, h, grab) {
    const H = h / 2;
    const rhs0 = M.map((row, i) => sum(row, v) + H * force[i]);
    const A0 = M.map((row, i) => row.map((a, j) => a + H * H * K[i][j]));
    const err = q.map((x, i) => x - set[i]);
    for (let i = 0; i < n; i++) {
      const k = K[i][i];
      if (real) {
        // Buckling/yield softening (drops to 15% residual stiffness above qCrit) + geometric fold-stop past 0.85 rad.
        const qc = qCrit[i],
          u = err[i] / qc,
          th = Math.tanh(u),
          sech2 = 1 - th * th;
        const qMax = 0.65,
          overStop = Math.max(0, Math.abs(q[i]) - qMax);
        const stopF = Math.sign(q[i]) * 80 * k * overStop * overStop;
        const stopK = 160 * k * overStop;
        const soft = 0.85 * k * (qc * th - err[i]) + stopF;
        rhs0[i] -= H * (sum(K[i], err) + soft);
        A0[i][i] += H * drag[i] + H * H * (0.85 * k * (sech2 - 1) + stopK);
      } else {
        const cubic = 6 * k * err[i] ** 3;
        rhs0[i] -= H * (sum(K[i], err) + cubic);
        A0[i][i] += H * drag[i] + H * H * 18 * k * err[i] ** 2;
      }
    }
    if (grab) {
      const { B, to } = grab,
        kg = 18;
      outer(A0, B, H * H * kg);
      const gap = to - sum(B, q);
      for (let i = 0; i < n; i++) rhs0[i] += H * kg * B[i] * gap;
    }
    // Jenkins slider at each mode: an interlayer shear spring that sticks up to the friction limit.
    // Solve it implicitly with an active set, checking stick or slip at the end of the step,
    // so the result converges as the step shrinks instead of chattering between states.
    const kt = modes.map((_, i) => K[i][i] * 1.5);
    const trial = (i, qi) => kt[i] * (qi - slip[i]);
    const status = (i, qi) => {
      if (contact[i] <= 0) return null; // No friction: free
      const f = trial(i, qi);
      return Math.abs(f) < contact[i] ? 0 : Math.sign(f);
    };
    const state = q.map((x, i) => status(i, x));
    let next;
    for (let iter = 0; iter < 8; iter++) {
      const A = A0.map((row) => row.slice()),
        rhs = rhs0.slice();
      for (let i = 0; i < n; i++) {
        if (state[i] === 0) {
          rhs[i] -= H * trial(i, q[i]);
          A[i][i] += H * H * kt[i];
        } else if (state[i]) rhs[i] -= H * state[i] * contact[i];
      }
      next = solve(A, rhs);
      let changed = false;
      for (let i = 0; i < n; i++) {
        const want = status(i, q[i] + H * next[i]);
        if (want !== state[i]) {
          state[i] = want;
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < n; i++)
      if (state[i]) slip[i] = q[i] + h * next[i] - (state[i] * contact[i]) / kt[i];
    for (let i = 0; i < n; i++) {
      q[i] += h * next[i];
      v[i] = 2 * next[i] - v[i];
      if (real) {
        if (Math.abs(q[i]) > 1.1) {
          q[i] = Math.sign(q[i]) * 1.1;
          v[i] *= 0.2;
        }
        if (modes[i].type !== "twist") {
          const over = q[i] - set[i];
          set[i] = Math.max(
            -0.65,
            Math.min(
              0.65,
              set[i] +
                Math.sign(over) *
                  Math.max(0, Math.abs(over) - qCrit[i]) *
                  (1 - Math.exp(-h * 3)),
            ),
          );
        }
      } else if (modes[i].type === "crease") {
        const over = q[i] - set[i];
        set[i] +=
          Math.sign(over) *
          Math.max(0, Math.abs(over) - 0.21) *
          (1 - Math.exp(-h * 3));
      }
    }
  }
  function flow(V, W, h, gravity = false, grab = null, alt = 10) {
    const force = gravity ? weight.slice() : zeros(n),
      F = [0, 0, 0],
      T = [0, 0, 0];
    const sigma =
      real && alt < b.spans[1]
        ? 0.55 * Math.exp((-2.4 * Math.max(0, alt)) / b.spans[1])
        : 0;
    const arEff = b.ar / (1 - sigma);
    const slope = (2 * Math.PI * arEff) / (arEff + 2);
    const ground = slope / ((2 * Math.PI * b.ar) / (b.ar + 2)); // lattice slopes are out of ground effect
    const kv = real ? Math.PI * Math.max(0, Math.min(1, 1 - b.ar / 3.5)) : 0;
    const gain = params.gain ?? (real ? AERO.gain : 1),
      cd0 = params.cd ?? (real ? AERO.cd : 0.022),
      shift = params.shift ?? (real ? AERO.shift : 0);
    // Pass 1: local flow angle of every patch, flex included. The lattice couples the wing patches,
    // so their attached lift needs all the angles first.
    for (let k = 0; k < patch.length; k++) {
      const p = patch[k];
      // The flex sums share one loop: the same additions in the same order as separate sums.
      const B = p.B, X = p.X, Y = p.Y;
      let bq = 0, xq = 0, yq = 0, plunge = 0;
      for (let i = 0; i < n; i++) {
        bq += B[i] * q[i];
        xq += X[i] * q[i];
        yq += Y[i] * q[i];
        plunge += B[i] * v[i];
      }
      const z = p.r[2] + bq;
      const nx = p.n[0] - xq * p.n[2],
        ny = p.n[1] - yq * p.n[2],
        nz = p.n[2];
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const u = V[0] + W[1] * z - W[2] * p.r[1],
        w = V[1] + W[2] * p.r[0] - W[0] * z,
        l = V[2] + W[0] * p.r[1] - W[1] * p.r[0] + plunge;
      const speed = Math.sqrt(u * u + w * w + l * l);
      const s = (u * nx + w * ny + l * nz) / (len * (speed + 1e-9));
      const attached = 1 / (1 + (Math.abs(s) / 0.27) ** 4);
      // The flex plunge velocity is a fast, local, unsteady angle: it loads its own patch through the
      // strip slope (as damping) and stays out of the lattice, whose coupling would make it stiff.
      const sPlunge = (plunge * nz) / (len * (speed + 1e-9));
      const L = local[k];
      L.z = z; L.nx = nx; L.ny = ny; L.nz = nz; L.len = len; L.u = u; L.w = w; L.l = l;
      L.speed = speed; L.s = s; L.attached = attached; L.sPlunge = sPlunge;
      // Attached circulation follows the flow angle; separated patches shed theirs.
      if (p.lattice) bound[latticeIndex[k]] = (s - sPlunge) * attached;
    }
    if (bound.length) circulation(loads.G, bound, circulations);
    for (let k = 0; k < patch.length; k++) {
      const p = patch[k];
      const x = p.r[0],
        y = p.r[1],
        { z, nx, ny, nz, len, u, w, l, speed, s, attached, sPlunge } = local[k];
      const vortex = real
        ? (kv * Math.abs(s) * Math.sqrt(Math.max(0, 1 - s * s))) /
          (1 + (Math.abs(s) / 0.52) ** 4)
        : 0;
      // Wing patches take their attached lift from the lattice: their own angle and every other wing
      // patch's, so a reflexed trailing edge trims the whole wing. The lattice already includes the
      // wing's own interference, so wake shielding applies only to the separated and vortex parts.
      const circ = p.lattice ? circulations[latticeIndex[k]] : 0;
      const target =
        -0.6125 *
        speed *
        speed *
        gain *
        (p.lattice
          ? s * p.wake * (1.28 * (1 - attached) + vortex) + circ * ground + sPlunge * slope * attached
          : s *
            p.wake *
            (1.28 + (slope - 1.28) * attached + vortex) *
            (1 + ((0.45 * u) / (speed + 1e-9)) * attached * p.fore));
      if (speed < 1e-6) p.pressure = 0;
      else
        p.pressure +=
          (target - p.pressure) *
          (1 - Math.exp((-h * speed) / (0.22 * mac)));
      const re = real ? Math.max(500, (speed * mac) / 1.5e-5) : 1e6;
      const cdLocal = real ? cd0 + 2.656 / Math.sqrt(re) + p.bluntDrag : cd0;
      const f = (p.pressure * p.a) / len,
        d = -0.6125 * p.wake * p.a * cdLocal * speed;
      const fx = f * nx + d * u,
        fy = f * ny + d * w,
        fz = f * nz + d * l;
      F[0] += fx;
      F[1] += fy;
      F[2] += fz;
      T[0] += y * fz - z * fy;
      // Move the pressure resultant only. Apply the same moment to the twist modes.
      const arm =
        (shift * mac * attached * u) / (speed + 1e-9);
      T[1] += z * fx - x * fz - arm * f * nz;
      T[2] += x * fy - y * fx + arm * f * ny;
      for (let i = 0; i < n; i++)
        force[i] += p.B[i] * fz + p.X[i] * arm * f * nz;
    }
    step(force, h, grab);
    return { F, M: T, added };
  }
  return {
    b,
    params,
    patch,
    modes,
    rest,
    q,
    v,
    M,
    K,
    drag,
    contact,
    qCrit,
    set,
    slip,
    weight,
    shape,
    bend,
    flow,
    step,
    tips,
    coords,
    clamped,
    mats,
    added,
    zeroLift,
    loads,
  };
}

// Shared live stock. Historical searches retain their recorded models.
export const settings = { ...stock };
export function displacement(B, q) {
  return sum(B, q);
}
export function tips(sheet, q) {
  return sheet.tips.map(({ B }) => -1000 * sum(B, q));
}

import { rng } from "./sheet.js";
// Same paired random draws as realism/copies.js, in the original study order.
export function copies(design, seed) {
  const random = rng(seed);
  return [
    design,
    ...["#0d8c88", "#2e63ad", "#ad47b4", "#db6621", "#334f71"].map(
      (color, i) => ({
        ...design,
        name: "Copy " + (i + 1),
        color,
        actions: design.actions.map((a) => {
          const x = random() * 2 - 1,
            y = random() * 2 - 1;
          if (a.type === "keel")
            return {
              ...a,
              height: a.height + 0.0005 * x,
              angle: a.angle + 2 * y,
            };
          return {
            ...a,
            offset: a.offset + 0.0005 * x,
            angle: a.angle + (Math.abs(a.angle) < 180 ? 2 * y : 0),
          };
        }),
      }),
    ),
  ];
}
