// Vortex-lattice lift distribution for a folded plane, solved once per design.
// Gives each wing patch its local attached-flow lift slope, so lift acts where potential flow puts
// it (near the quarter chord, concentrated at the root and leading edge) rather than spread evenly
// over the paper. Checked against AeroSandbox's VLM in bench/validation.
//
// Frame: the airframe's CG-centred body frame, x forward, y right, z down (metres).

const WING = 0.5; // |n_z| above this is a lifting surface; steeper faces (keel, winglets) are not
const STRIPS = 24; // spanwise strips per side (converged within ~0.01 chord in lift centre)
const CHORD = 8; // chordwise panels
const FAR = 50; // trailing legs, metres aft

// Leading edge, trailing edge and height of the wing faces along the line y = const.
function section(tris, y) {
  let le = -Infinity, te = Infinity, sx = 0, sz = 0, sxx = 0, sxz = 0, n = 0;
  for (const t of tris) {
    for (let i = 0; i < 3; i++) {
      const a = t[i], b = t[(i + 1) % 3];
      if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue;
      const s = (y - a[1]) / (b[1] - a[1]);
      const x = a[0] + s * (b[0] - a[0]), z = a[2] + s * (b[2] - a[2]);
      le = Math.max(le, x);
      te = Math.min(te, x);
      sx += x; sz += z; sxx += x * x; sxz += x * z; n++;
    }
  }
  if (n < 2 || le - te < 1e-3) return null;
  // Height at the leading edge from a straight-line fit, so a tilted wing keeps its tilt.
  const vx = sxx / n - (sx / n) ** 2;
  const k = vx > 1e-9 ? (sxz / n - (sx / n) * (sz / n)) / vx : 0;
  return { y, le, te, z: sz / n + k * (le - sx / n), tilt: k };
}

// Stations along one half-span (side = +1 right, -1 left), from the centreline to the tip.
function stations(tris, side) {
  const half = tris.filter((t) => side * (t[0][1] + t[1][1] + t[2][1]) > 0);
  if (!half.length) return [];
  const ys = half.flatMap((t) => t.map((p) => side * p[1]));
  const y0 = Math.max(0, Math.min(...ys)), y1 = Math.max(...ys);
  let found = [];
  for (let i = 0; i <= 3 * STRIPS; i++) {
    const s = section(half, side * (y0 + 1e-4 + ((y1 - y0 - 2e-4) * i) / (3 * STRIPS)));
    if (s) found.push(s);
  }
  if (found.length < 2) return [];
  const big = Math.max(...found.map((s) => s.le - s.te));
  // Drop slivers inside the keel fold; the fuselage carries lift across to the centreline.
  while (found.length > 2 && found[0].le - found[0].te < 0.5 * big) found.shift();
  found.unshift({ ...found[0], y: 0 });
  // Resample to STRIPS + 1 stations evenly in |y|.
  const yEnd = Math.abs(found.at(-1).y);
  const out = [];
  for (let i = 0; i <= STRIPS; i++) {
    const y = (yEnd * i) / STRIPS;
    let j = 1;
    while (j < found.length - 1 && Math.abs(found[j].y) < y) j++;
    const a = found[j - 1], b = found[j], ya = Math.abs(a.y), yb = Math.abs(b.y);
    const f = yb > ya ? Math.min(1, Math.max(0, (y - ya) / (yb - ya))) : 0;
    const mix = (k) => a[k] + f * (b[k] - a[k]);
    out.push({ y: side * y, le: mix("le"), te: mix("te"), z: mix("z") });
  }
  return out;
}

// Velocity at p induced by a unit-strength straight vortex segment a -> b. Written out in scalars:
// this runs a few hundred thousand times per design.
function segment(p, a, b, out) {
  const x1 = p[0] - a[0], y1 = p[1] - a[1], z1 = p[2] - a[2];
  const x2 = p[0] - b[0], y2 = p[1] - b[1], z2 = p[2] - b[2];
  const cx = y1 * z2 - z1 * y2, cy = z1 * x2 - x1 * z2, cz = x1 * y2 - y1 * x2;
  const cc = cx * cx + cy * cy + cz * cz;
  const l1 = Math.hypot(x1, y1, z1), l2 = Math.hypot(x2, y2, z2);
  if (cc < 1e-14 || l1 < 1e-9 || l2 < 1e-9) return;
  const k = ((b[0] - a[0]) * (x1 / l1 - x2 / l2) + (b[1] - a[1]) * (y1 / l1 - y2 / l2) + (b[2] - a[2]) * (z1 / l1 - z2 / l2)) / (4 * Math.PI * cc);
  out[0] += k * cx; out[1] += k * cy; out[2] += k * cz;
}

// Panels of one half: corners interpolated between stations, ordered left to right in y.
function panels(st) {
  const ordered = st[st.length - 1].y < 0 ? [...st].reverse() : st;
  const out = [];
  for (let s = 0; s + 1 < ordered.length; s++) {
    const A = ordered[s], B = ordered[s + 1];
    const at = (S, f) => [S.le - f * (S.le - S.te), S.y, S.z];
    for (let c = 0; c < CHORD; c++) {
      const f0 = c / CHORD, f1 = (c + 1) / CHORD;
      const p = [at(A, f0), at(B, f0), at(B, f1), at(A, f1)]; // LE-left, LE-right, TE-right, TE-left
      const q = (P, Q, f) => P.map((v, i) => v + f * (Q[i] - v));
      const bound = [q(p[0], p[3], 0.25), q(p[1], p[2], 0.25)];
      const ctrl = q(q(p[0], p[3], 0.75), q(p[1], p[2], 0.75), 0.5);
      const d1 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
      const d2 = [p[1][0] - p[3][0], p[1][1] - p[3][1], p[1][2] - p[3][2]];
      let n = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
      const area = Math.hypot(...n) / 2;
      if (n[2] > 0) n = n.map((v) => -v); // upward normal (body z is down)
      const len = Math.hypot(...n);
      out.push({ corners: p, bound, ctrl, n: n.map((v) => v / len), area, ys: [Math.min(A.y, B.y), Math.max(A.y, B.y)], strip: [A, B], c });
    }
  }
  return out;
}

// LU factorisation with partial pivoting, reused for one solve per wing patch.
function lu(A) {
  const n = A.length, piv = [...Array(n).keys()];
  for (let i = 0; i < n; i++) {
    let m = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]];
    [piv[i], piv[m]] = [piv[m], piv[i]];
    const top = A[i];
    for (let r = i + 1; r < n; r++) {
      const row = A[r];
      const f = (row[i] /= top[i]);
      if (f) for (let c = i + 1; c < n; c++) row[c] -= f * top[c];
    }
  }
  return (b) => {
    const x = Float64Array.from(piv, (k) => b[k]);
    for (let i = 0; i < n; i++) {
      const row = A[i];
      let v = x[i];
      for (let c = 0; c < i; c++) v -= row[c] * x[c];
      x[i] = v;
    }
    for (let i = n - 1; i >= 0; i--) {
      const row = A[i];
      let v = x[i];
      for (let c = i + 1; c < n; c++) v -= row[c] * x[c];
      x[i] = v / row[i];
    }
    return x;
  };
}

const inside = (t, x, y) => {
  const d = (a, b) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const d1 = d(t[0], t[1]), d2 = d(t[1], t[2]), d3 = d(t[2], t[0]);
  return !((d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12) && (d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12));
};

// Linear vortex-lattice influence of the wing patches on each other, solved once per design.
// Each lattice panel takes its flow-angle boundary condition from the wing patch under its control
// point and hands its load to the patch under its bound vortex, so
//   attached normal force per area on patch i = q * sum_j G[i][j] * s_j,
// where s_j is the sine of patch j's local flow angle, including hand shaping (camber, reflex,
// washout) and in-flight flex. Lift therefore sits where potential flow puts it, and a trailing-
// edge reflex trims the whole wing the way a flap does (thin-airfoil theory), not just its own strip.
// Non-wing patches (keels, winglets) are left to the strip model.
export function influence(patches) {
  const wing = patches.map((p, i) => i).filter((i) => Math.abs(patches[i].n[2]) > WING);
  const raw = wing.flatMap((i) => patches[i].polys);
  if (!raw.length) return null;
  // Work about the wing's own centre plane: folded layers can put the CG a little off it, and a
  // symmetric wing must load symmetrically about its geometry, not about the CG.
  const yy = raw.flatMap((t) => t.map((q) => q[1]));
  const ym = (Math.min(...yy) + Math.max(...yy)) / 2;
  const tris = raw.map((t) => t.map((q) => [q[0], q[1] - ym, q[2]]));
  const right = stations(tris, 1);
  let left = stations(tris, -1);
  if (right.length < 2 || left.length < 2) return null;
  // A mirror-symmetric planform is meshed as two mirrored halves.
  const tip = Math.abs(right.at(-1).y);
  const symmetric = Array.from({ length: 16 }, (_, i) => ((i + 0.5) / 16) * tip).every((y) => {
    const R = section(tris, y), L = section(tris, -y);
    if (!R || !L) return !R && !L;
    return ["le", "te", "z"].every((k) => Math.abs(L[k] - R[k]) < 1e-6);
  });
  // Both halves then use the average of the two: each half's stations depend on how its faces happen
  // to be triangulated, which would otherwise make a plane and its mirror image lift differently.
  if (symmetric) {
    const L = left, mean = (a, b) => (a + b) / 2;
    const both = right.map((S, i) => ({ y: mean(S.y, -L[i].y), le: mean(S.le, L[i].le), te: mean(S.te, L[i].te), z: mean(S.z, L[i].z) }));
    right.splice(0, right.length, ...both);
    left = right.map((S) => ({ ...S, y: -S.y }));
  }
  const P = [...panels(left), ...panels(right)];
  const n = P.length;

  // Which wing patch owns a point of the planform: the largest patch whose faces contain it (the
  // outer layer of a stack), else the nearest patch centre. Ties resolve on mirror-invariant keys.
  const order = wing.map((i, k) => ({ i, k, p: patches[i] }))
    .sort((A, B) => B.p.a - A.p.a || A.p.r[0] - B.p.r[0] || Math.abs(A.p.r[1] - ym) - Math.abs(B.p.r[1] - ym) || A.p.r[2] - B.p.r[2]);
  const owner = (x, y) => {
    const Y = y + ym;
    for (const o of order) if (o.p.polys.some((t) => inside(t, x, Y))) return o.k;
    let best = 0, gap = Infinity;
    for (const o of order) {
      const d = (o.p.r[0] - x) ** 2 + (o.p.r[1] - Y) ** 2;
      if (d < gap - 1e-15) { gap = d; best = o.k; }
    }
    return best;
  };
  const ctrlOwner = P.map((p) => owner(p.ctrl[0], p.ctrl[1]));
  const loadOwner = P.map((p) => owner((p.bound[0][0] + p.bound[1][0]) / 2, (p.bound[0][1] + p.bound[1][1]) / 2));

  // Influence of each horseshoe on each control point, in the panel normal direction.
  const A = P.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    const cp = P[i].ctrl;
    for (let j = 0; j < n; j++) {
      const [ba, bb] = P[j].bound;
      const v = [0, 0, 0];
      segment(cp, [ba[0] - FAR, ba[1], ba[2]], ba, v);
      segment(cp, ba, bb, v);
      segment(cp, bb, [bb[0] - FAR, bb[1], bb[2]], v);
      A[i][j] = v[0] * P[i].n[0] + v[1] * P[i].n[1] + v[2] * P[i].n[2];
    }
  }
  const solve = lu(A);
  // Normal load per unit dynamic pressure from unit circulation on each panel (Kutta-Joukowski with
  // the freestream along -x): |2 V x dl| projected on the panel normal.
  const unitLoad = P.map((p) => {
    const [ba, bb] = p.bound, dl = [bb[0] - ba[0], bb[1] - ba[1], bb[2] - ba[2]];
    const f = [0, 2 * dl[2], -2 * dl[1]]; // 2 * ([-1,0,0] x dl)
    return f[0] * p.n[0] + f[1] * p.n[1] + f[2] * p.n[2];
  });
  // Panels and patches disagree a little in tilt (the lattice is a smoothed planform) and may face
  // opposite ways (a layer folded under). Convert between them through the vertical: a patch flow
  // angle s puts inflow s * nz_panel / nz_patch through the panel, and a panel's normal load
  // gives the patch the normal load with the same vertical component. A uniformly inclined plane
  // then reproduces the lattice's own freestream solution exactly.
  const ratio = (k, o) => P[k].n[2] / patches[wing[o]].n[2];
  const m = wing.length;
  const G = wing.map(() => new Float64Array(m));
  for (let j = 0; j < m; j++) {
    // A unit flow angle on patch j, in its own normal's sign convention (per radian).
    const rhs = ctrlOwner.map((o, k) => (o === j ? -ratio(k, o) : 0));
    if (!rhs.some((v) => v)) continue;
    const g = solve(rhs);
    for (let k = 0; k < n; k++) {
      const o = loadOwner[k];
      G[o][j] += (g[k] * unitLoad[k] * ratio(k, o)) / patches[wing[o]].a;
    }
  }
  // The circulation's orientation is a convention: a plane inclined nose-up must lift. With s taken
  // along each patch normal, that is a positive sum of G weighted by -nz on both sides.
  let total = 0;
  for (let i = 0; i < m; i++)
    for (let j = 0; j < m; j++) total += G[i][j] * patches[wing[i]].n[2] * patches[wing[j]].n[2] * patches[wing[i]].a;
  if (total < 0) for (const row of G) for (let j = 0; j < m; j++) row[j] = -row[j];
  const area = P.reduce((s, p) => s + p.area * Math.abs(p.n[2]), 0);
  return { wing, G, symmetric, cla: Math.abs(total) / area, area };
}

// Attached lift slope per patch for a uniformly inclined wing (row sums of the influence matrix),
// null for non-lifting patches. Used by the validation scripts.
export function liftDistribution(patches) {
  const inf = influence(patches);
  if (!inf) return null;
  const slopes = patches.map(() => null);
  inf.wing.forEach((i, k) => (slopes[i] = inf.G[k].reduce((s, v) => s + v, 0)));
  const W = inf.wing.reduce((s, i) => s + slopes[i] * patches[i].a, 0);
  const xLift = inf.wing.reduce((s, i) => s + slopes[i] * patches[i].a * patches[i].r[0], 0) / W;
  return { slopes, cla: inf.cla, area: inf.area, xLift, symmetric: inf.symmetric };
}
