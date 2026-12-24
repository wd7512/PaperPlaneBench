import { bend, deflect, dz } from "./compliance.js";
import { dot, cross, add, mul, sub } from "./airframe.js";
const rad = Math.PI / 180;
export function transform([a, b, c, d]) {
  return [
    [1 - 2 * (c * c + d * d), 2 * (b * c - a * d), 2 * (b * d + a * c)],
    [2 * (b * c + a * d), 1 - 2 * (b * b + d * d), 2 * (c * d - a * b)],
    [2 * (b * d - a * c), 2 * (c * d + a * b), 1 - 2 * (b * b + c * c)],
  ];
}
export const apply = (m, p) => m.map((v) => dot(v, p));
function transpose(m, p) {
  return [0, 1, 2].map((i) => p[0] * m[0][i] + p[1] * m[1][i] + p[2] * m[2][i]);
}
// Li et al., JFM 937 (2022), eqs 5.2 and 5.6. Fraction of mean chord.
export function pressureOffset(alpha) {
  const f = (1 - Math.tanh((alpha - 14 * rad) / (6 * rad))) / 2;
  return (
    f * (0.3 - 3.5 * alpha ** 2) + (1 - f) * 0.2 * (1 - alpha / (Math.PI / 2))
  );
}
export function loads(b, v, w, report = false, model = {}) {
  const tip = model.D ? bend(b, loads(b, v, w, true).detail, model.D) : 0;
  const slope = (2 * Math.PI * b.ar) / (b.ar + 2);
  let F = [0, 0, 0],
    M = [0, 0, 0];
  const detail = [];
  for (const patch of b.patches) {
    const { r, n } = tip ? deflect(b, patch, tip) : patch,
      a = patch.a;
    const u = add(v, cross(w, r)),
      speed = Math.hypot(...u);
    const vn = dot(u, n),
      s = vn / (speed + 1e-9);
    const k = -0.6125 * a * speed;
    const dx = model.moving
      ? (Math.sign(u[0]) *
          pressureOffset(Math.asin(Math.min(1, Math.abs(s)))) *
          b.area) /
        b.spans[1]
      : (model.cp || 0) * b.spans[0];
    // Evaluate normal velocity at the same point as its applied load.
    const flow = dx ? add(u, [0, w[2] * dx, -w[1] * dx]) : u;
    const speedN = dx ? Math.hypot(...flow) : speed;
    const vnN = dx ? dot(flow, n) : vn;
    const sn = vnN / (speedN + 1e-9);
    const normal =
      -0.6125 * a * speedN * vnN * (slope + (1.28 - slope) * sn * sn);
    const force = add(mul(n, normal), mul(u, k * 0.022));
    F = add(F, force);
    M = add(M, cross(r, force));
    // Perturb the normal force application point along the chord.
    if (dx) M = add(M, cross([dx, 0, 0], mul(n, normal)));
    if (report) detail.push({ r, force, pressure: normal / a });
  }
  return { F, M, detail, tip };
}
// Steady wind in world axes (forward, right, down). A number is a crosswind toward +y.
export const windVector = (wind) => (Array.isArray(wind) ? wind : [0, wind, 0]);
// Gaussian elimination with partial pivoting for the 6x6 rigid-body system.
function solve6(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = M[r][n];
    for (let k = r + 1; k < n; k++) v -= M[r][k] * x[k];
    x[r] = v / M[r][r];
  }
  return x;
}
function rate(b, s, wind, model, response) {
  const [x, y, z, u, v, w, a, i, j, k, p, q, r] = s;
  const R = transform([a, i, j, k]),
    omega = [p, q, r],
    W = windVector(wind);
  const vr = transpose(R, [u - W[0], v - W[1], w - W[2]]);
  const { F, M, tip = 0, added } = response ?? loads(b, vr, omega, false, model);
  let acc, spin;
  if (added) {
    // Body-axis equations in the wind frame with the added air mass on the acceleration side only.
    // The quasi-steady patch loads already carry the steady potential-flow forces and moments,
    // so the velocity-coupled added-mass terms (Munk moment) are left out to avoid counting them twice.
    const m = b.mass, gB = transpose(R, [0, 0, 9.81 * m]);
    const f = sub(add(F, gB), mul(cross(omega, vr), m));
    const mo = sub(M, cross(omega, apply(b.I, omega)));
    const sys = added.map((row, r6) => row.map((val, c6) =>
      val + (r6 < 3 && c6 < 3 ? (r6 === c6 ? m : 0) : r6 >= 3 && c6 >= 3 ? b.I[r6 - 3][c6 - 3] : 0)));
    const sol = solve6(sys, [...f, ...mo]);
    const wb = transpose(R, W);
    // vr changes as dvb/dt + w x wb in body axes, and the world acceleration is R (dvb/dt + w x vb).
    acc = apply(R, add(sub(sol.slice(0, 3), cross(omega, wb)), cross(omega, add(vr, wb))));
    spin = sol.slice(3);
  } else {
    acc = mul(apply(R, F), 1 / b.mass);
    acc[2] += 9.81;
    spin = apply(b.inv, sub(M, cross(omega, apply(b.I, omega))));
  }
  return {
    tip,
    k: [
      u,
      v,
      w,
      ...acc,
      -(i * p + j * q + k * r) / 2,
      (a * p + j * r - k * q) / 2,
      (a * q + k * p - i * r) / 2,
      (a * r + i * q - j * p) / 2,
      ...spin,
    ],
  };
}
function step(s, k, h) {
  const out = s.map((x, i) => x + k[i] * h);
  const norm = Math.hypot(...out.slice(6, 10));
  for (let j = 6; j < 10; j++) out[j] /= norm;
  return out;
}
export function fly(
  b,
  {
    speed = 8,
    angle = 8,
    offset = 4,
    wind = 0,
    bank = 0,
    height = 1.6,
    dt = 0.005,
    maxTime = 10,
    ceilingM = Infinity,
    restitution = 0.2,
    friction = 0.3,
    model = {},
    sheet = null,
  } = {},
) {
  const W = windVector(wind);
  // offset is the release angle of attack, measured from the wing's zero-lift line when the sheet
  // knows it (realistic model), else from the body axis.
  const theta = ((angle + offset) * rad + (sheet?.zeroLift ?? 0)) / 2,
    phi = (bank * rad) / 2;
  let s = [
    0,
    0,
    -height,
    speed * Math.cos(angle * rad),
    0,
    -speed * Math.sin(angle * rad),
    Math.cos(theta) * Math.cos(phi),
    Math.cos(theta) * Math.sin(phi),
    Math.sin(theta) * Math.cos(phi),
    -Math.sin(theta) * Math.sin(phi),
    0,
    0,
    0,
  ];
  const path = [];
  for (let i = 0; i * dt <= maxTime; i++) {
    const rot = transform(s.slice(6, 10));
    const flex = sheet?.q.slice();
    // The sheet advances its flex and pressure state in two half steps, so the midpoint stage
    // below sees loads evaluated at the midpoint state. That keeps the rigid body second order.
    const airflow = (state, h) => sheet?.flow(
      transpose(transform(state.slice(6, 10)), [state[3] - W[0], state[4] - W[1], state[5] - W[2]]),
      state.slice(10, 13),
      h,
      false,
      null,
      -state[2],
    );
    const aero = airflow(s, dt / 2);
    let { k, tip } = rate(b, s, wind, model, aero);
    let clearance = -s[2], top = -s[2];
    const near = []; // [height, point] of everything that could be touching the ceiling
    if (sheet) {
      for (const { r, B, skin } of sheet.coords) {
        let z = 0;
        for (let j = 0; j < B.length; j++) z += B[j] * flex[j];
        const altitude = -s[2] - dot(rot[2], r) - rot[2][2] * z;
        clearance = Math.min(clearance, altitude - skin);
        if (altitude + skin > top) top = altitude + skin;
        if (altitude + skin >= ceilingM - CONTACT_BAND) near.push([altitude + skin, [r[0], r[1], r[2] + z]]);
      }
    } else
      for (const p of b.points) {
        const altitude = -s[2] - dot(rot[2], p) - rot[2][2] * dz(b.mode, p[1], tip);
        clearance = Math.min(clearance, altitude);
        top = Math.max(top, altitude);
      }
    const point = {
      t: i * dt,
      pos: s.slice(0, 3),
      q: s.slice(6, 10),
      speed: Math.hypot(...s.slice(3, 6)),
      tip,
      flex,
      clearance,
      top,
    };
    if (!Number.isFinite(clearance + top)) throw Error("Non-finite trajectory");
    if (top >= ceilingM) {
      // Contact with the ceiling: move the sheet back below it and apply an inelastic impulse with
      // Coulomb friction at the highest point. The flight continues, so the outcome changes
      // smoothly with how hard the plane strikes rather than ending the flight at first touch.
      const excess = top - ceilingM;
      s[2] += excess;
      point.pos = s.slice(0, 3);
      point.top = ceilingM;
      point.clearance = clearance - excess;
      if (ceilingImpulse(b, s, rot, contactPoint(near, top), restitution, friction)) point.ceilingHit = true;
      ({ k } = rate(b, s, wind, model, aero));
    }
    if (i && clearance <= 0) {
      const prev = path.at(-1);
      const end = interpolate(
        prev,
        point,
        prev.clearance / (prev.clearance - clearance),
      );
      end.clearance = 0;
      path.push(end);
      return path;
    }
    path.push(point);

    const mid = step(s, k, dt * 0.5);
    s = step(s, rate(b, mid, wind, model, airflow(mid, dt / 2)).k, dt);
  }
  throw Error(`No touchdown in ${maxTime} s`);
}
// The sheet touches with everything within CONTACT_BAND of its highest point. The impulse acts at
// the middle of that patch, so two wing tips hitting together give no roll or yaw. Using extents
// rather than an average keeps it independent of how densely each side is meshed.
const CONTACT_BAND = 0.002;
function contactPoint(near, top) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const [height, r] of near) {
    if (height < top - CONTACT_BAND) continue;
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], r[i]);
      hi[i] = Math.max(hi[i], r[i]);
    }
  }
  return lo[0] <= hi[0] ? lo.map((x, i) => (x + hi[i]) / 2) : [0, 0, 0];
}
// Returns true if the contact point was moving up into the ceiling.
function ceilingImpulse(b, s, R, rc, e, mu) {
  const V = s.slice(3, 6), omega = s.slice(10, 13);
  const vc = add(V, apply(R, cross(omega, rc)));
  if (vc[2] >= 0) return false; // World z is down: separating or resting.
  const n = [0, 0, 1], nb = transpose(R, n);
  const k = 1 / b.mass + dot(nb, cross(apply(b.inv, cross(rc, nb)), rc));
  const jn = (-(1 + e) * vc[2]) / k;
  const vt = [vc[0], vc[1], 0], speedT = Math.hypot(...vt);
  const jt = speedT > 1e-9 ? Math.min(mu * jn, speedT * b.mass) : 0;
  const J = add(mul(n, jn), speedT > 1e-9 ? mul(vt, -jt / speedT) : [0, 0, 0]);
  const dV = mul(J, 1 / b.mass), dW = apply(b.inv, cross(rc, transpose(R, J)));
  for (let i = 0; i < 3; i++) {
    s[3 + i] += dV[i];
    s[10 + i] += dW[i];
  }
  return true;
}
function interpolate(a, b, u) {
  const mix = (x, y) => x + (y - x) * u;
  const q = a.q.map((x, i) => mix(x, b.q[i]));
  return {
    t: mix(a.t, b.t),
    flex: a.flex?.map((v, i) => mix(v, b.flex[i])),
    tip: mix(a.tip || 0, b.tip || 0),
    pos: a.pos.map((x, i) => mix(x, b.pos[i])),
    q: mul(q, 1 / Math.hypot(...q)),
    speed: mix(a.speed, b.speed),
    top: mix(a.top, b.top),
    clearance: mix(a.clearance, b.clearance),
  };
}
export function sample(path, t) {
  if (t >= path.at(-1).t) return path.at(-1);
  if (t <= 0) return path[0];
  const j = Math.min(path.length - 2, Math.floor(t / path[1].t));
  return interpolate(
    path[j],
    path[j + 1],
    (t - path[j].t) / (path[j + 1].t - path[j].t),
  );
}
