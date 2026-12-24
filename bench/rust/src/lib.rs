//! Prototype port of the flight loop: `fly` in sim/panelFlight.js and `flow`/`step` in sim/paper.js,
//! realistic model only. JavaScript still builds the plane (paper() and the vortex lattice) and
//! passes it in as one array of numbers, laid out as bench/rust/flight.mjs packs it.
//! The arithmetic is kept in the same order as the JavaScript so the two can be compared closely.

const RAD: f64 = std::f64::consts::PI / 180.0;
const CONTACT_BAND: f64 = 0.002;
type V3 = [f64; 3];
type M3 = [V3; 3];

fn dot(a: V3, b: V3) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn add(a: V3, b: V3) -> V3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
fn sub(a: V3, b: V3) -> V3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
fn mul(a: V3, t: f64) -> V3 { [a[0] * t, a[1] * t, a[2] * t] }
fn apply(m: &M3, p: V3) -> V3 { [dot(m[0], p), dot(m[1], p), dot(m[2], p)] }
fn transpose(m: &M3, p: V3) -> V3 {
    std::array::from_fn(|i| p[0] * m[0][i] + p[1] * m[1][i] + p[2] * m[2][i])
}
fn transform([a, b, c, d]: [f64; 4]) -> M3 {
    [
        [1.0 - 2.0 * (c * c + d * d), 2.0 * (b * c - a * d), 2.0 * (b * d + a * c)],
        [2.0 * (b * c + a * d), 1.0 - 2.0 * (b * b + d * d), 2.0 * (c * d - a * b)],
        [2.0 * (b * d - a * c), 2.0 * (c * d + a * b), 1.0 - 2.0 * (b * b + c * c)],
    ]
}
/// Math.hypot as V8 computes it: scaled by the largest term, with a compensated sum.
fn hypot(values: &[f64]) -> f64 {
    let max = values.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
    if max == 0.0 { return 0.0; }
    let (mut sum, mut compensation) = (0.0, 0.0);
    for v in values {
        let n = v.abs() / max;
        let summand = n * n - compensation;
        let next = sum + summand;
        compensation = (next - sum) - summand;
        sum = next;
    }
    sum.sqrt() * max
}
fn sign(x: f64) -> f64 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x } }
fn sum(a: &[f64], b: &[f64]) -> f64 { a.iter().zip(b).fold(0.0, |s, (x, y)| s + x * y) }

struct Reader<'a>(&'a [f64]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> &'a [f64] {
        let (head, tail) = self.0.split_at(n);
        self.0 = tail;
        head
    }
    fn one(&mut self) -> f64 { self.take(1)[0] }
    fn v3(&mut self) -> V3 { let s = self.take(3); [s[0], s[1], s[2]] }
    fn m3(&mut self) -> M3 { [self.v3(), self.v3(), self.v3()] }
}

/// The built plane and its moving state. Per-patch values are stored one array per quantity, and the
/// mode and lattice tables column by column, so that the compiler can work on two patches at once.
struct Sheet<'a> {
    n: usize,
    np: usize,
    nw: usize,
    mass: f64,
    inertia: M3,
    inverse: M3,
    added: &'a [f64],
    ar: f64,
    span: f64,
    mac: f64,
    gain: f64,
    cd0: f64,
    shift: f64,
    m: &'a [f64],
    k: &'a [f64],
    drag: &'a [f64],
    contact: &'a [f64],
    qcrit: &'a [f64],
    twist: &'a [f64],
    patch: &'a [f64], // np each of: rx ry rz nx ny nz area wake bluntDrag fore lattice_row
    bm: &'a [f64],    // n columns of np
    xm: &'a [f64],
    ym: &'a [f64],
    gt: &'a [f64], // lattice influence, nw columns of nw
    coords: &'a [f64], // per point: r[3], skin, B[n]
    tips: &'a [f64],   // 2 x n
    q: Vec<f64>,
    v: Vec<f64>,
    slip: Vec<f64>,
    set: Vec<f64>,
    pressure: Vec<f64>,
    // scratch
    local: Vec<[f64; 13]>,
    bq: Vec<f64>,
    xq: Vec<f64>,
    yq: Vec<f64>,
    plunge: Vec<f64>,
    bound: Vec<f64>,
    circ: Vec<f64>,
}

impl<'a> Sheet<'a> {
    fn read(r: &mut Reader<'a>) -> Self {
        let (n, np, nw, nc) = (r.one() as usize, r.one() as usize, r.one() as usize, r.one() as usize);
        let mass = r.one();
        let inertia = r.m3();
        let inverse = r.m3();
        let added = r.take(36);
        let (ar, span, mac, gain, cd0, shift) = (r.one(), r.one(), r.one(), r.one(), r.one(), r.one());
        let m = r.take(n * n);
        let k = r.take(n * n);
        let (drag, contact, qcrit, twist, rest) = (r.take(n), r.take(n), r.take(n), r.take(n), r.take(n));
        let patch = r.take(11 * np);
        let (bm, xm, ym) = (r.take(n * np), r.take(n * np), r.take(n * np));
        let gt = r.take(nw * nw);
        let coords = r.take(nc * (4 + n));
        let tips = r.take(2 * n);
        Sheet {
            n, np, nw, mass, inertia, inverse, added, ar, span, mac, gain, cd0, shift, m, k, drag, contact,
            qcrit, twist, patch, bm, xm, ym, gt, coords, tips,
            q: rest.to_vec(), v: vec![0.0; n], slip: rest.to_vec(), set: rest.to_vec(), pressure: vec![0.0; np],
            local: vec![[0.0; 13]; np], bq: vec![0.0; np], xq: vec![0.0; np], yq: vec![0.0; np],
            plunge: vec![0.0; np], bound: vec![0.0; nw], circ: vec![0.0; nw],
        }
    }

    /// Air loads on the flexing sheet, then one structural half step. Returns body force and moment.
    fn flow(&mut self, vel: V3, w: V3, h: f64, alt: f64) -> (V3, V3) {
        let (n, np, nw) = (self.n, self.np, self.nw);
        let mut force = vec![0.0; n];
        let (mut f_total, mut t_total) = ([0.0; 3], [0.0; 3]);
        let sigma = if alt < self.span { 0.55 * f64::exp((-2.4 * alt.max(0.0)) / self.span) } else { 0.0 };
        let ar_eff = self.ar / (1.0 - sigma);
        let pi = std::f64::consts::PI;
        let slope = (2.0 * pi * ar_eff) / (ar_eff + 2.0);
        let ground = slope / ((2.0 * pi * self.ar) / (self.ar + 2.0));
        let kv = pi * (1.0 - self.ar / 3.5).min(1.0).max(0.0);
        let col = |i: usize| &self.patch[i * np..(i + 1) * np];
        let (rx, ry, rz) = (col(0), col(1), col(2));
        let (pnx, pny, pnz) = (col(3), col(4), col(5));
        let (area, wake, blunt, fore, row) = (col(6), col(7), col(8), col(9), col(10));

        self.bq.fill(0.0);
        self.xq.fill(0.0);
        self.yq.fill(0.0);
        self.plunge.fill(0.0);
        for i in 0..n {
            let (q, v) = (self.q[i], self.v[i]);
            let b = &self.bm[i * np..(i + 1) * np];
            let x = &self.xm[i * np..(i + 1) * np];
            let y = &self.ym[i * np..(i + 1) * np];
            for (s, b) in self.bq.iter_mut().zip(b) { *s += b * q; }
            for (s, x) in self.xq.iter_mut().zip(x) { *s += x * q; }
            for (s, y) in self.yq.iter_mut().zip(y) { *s += y * q; }
            for (s, b) in self.plunge.iter_mut().zip(b) { *s += b * v; }
        }
        for k in 0..np {
            let z = rz[k] + self.bq[k];
            let nx = pnx[k] - self.xq[k] * pnz[k];
            let ny = pny[k] - self.yq[k] * pnz[k];
            let nz = pnz[k];
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            let u = vel[0] + w[1] * z - w[2] * ry[k];
            let wv = vel[1] + w[2] * rx[k] - w[0] * z;
            let l = vel[2] + w[0] * ry[k] - w[1] * rx[k] + self.plunge[k];
            let speed = (u * u + wv * wv + l * l).sqrt();
            let s = (u * nx + wv * ny + l * nz) / (len * (speed + 1e-9));
            let a = s.abs() / 0.27;
            let attached = 1.0 / (1.0 + (a * a) * (a * a));
            let s_plunge = (self.plunge[k] * nz) / (len * (speed + 1e-9));
            self.local[k] = [z, nx, ny, nz, len, u, wv, l, speed, s, attached, s_plunge, 0.0];
            if row[k] >= 0.0 { self.bound[row[k] as usize] = (s - s_plunge) * attached; }
        }
        self.circ.fill(0.0);
        for j in 0..nw {
            let x = self.bound[j];
            for (c, g) in self.circ.iter_mut().zip(&self.gt[j * nw..(j + 1) * nw]) { *c += g * x; }
        }
        for k in 0..np {
            let [z, nx, ny, nz, len, u, wv, l, speed, s, attached, s_plunge, _] = self.local[k];
            let a = s.abs() / 0.52;
            let vortex = (kv * s.abs() * (1.0 - s * s).max(0.0).sqrt()) / (1.0 + (a * a) * (a * a));
            let lattice = row[k] >= 0.0;
            let circ = if lattice { self.circ[row[k] as usize] } else { 0.0 };
            let target = -0.6125 * speed * speed * self.gain
                * if lattice {
                    s * wake[k] * (1.28 * (1.0 - attached) + vortex) + circ * ground + s_plunge * slope * attached
                } else {
                    s * wake[k]
                        * (1.28 + (slope - 1.28) * attached + vortex)
                        * (1.0 + ((0.45 * u) / (speed + 1e-9)) * attached * fore[k])
                };
            let p = &mut self.pressure[k];
            if speed < 1e-6 { *p = 0.0; } else { *p += (target - *p) * (1.0 - f64::exp((-h * speed) / (0.22 * self.mac))); }
            let re = ((speed * self.mac) / 1.5e-5).max(500.0);
            let cd = self.cd0 + 2.656 / re.sqrt() + blunt[k];
            let f = (*p * area[k]) / len;
            let d = -0.6125 * wake[k] * area[k] * cd * speed;
            let (fx, fy, fz) = (f * nx + d * u, f * ny + d * wv, f * nz + d * l);
            f_total[0] += fx;
            f_total[1] += fy;
            f_total[2] += fz;
            t_total[0] += ry[k] * fz - z * fy;
            let arm = (self.shift * self.mac * attached * u) / (speed + 1e-9);
            t_total[1] += z * fx - rx[k] * fz - arm * f * nz;
            t_total[2] += rx[k] * fy - ry[k] * fx + arm * f * ny;
            for i in 0..n {
                force[i] += self.bm[i * np + k] * fz + self.xm[i * np + k] * arm * f * nz;
            }
        }
        self.step(&force, h);
        (f_total, t_total)
    }

    /// Implicit midpoint flex step with buckling, creep and interlayer friction.
    fn step(&mut self, force: &[f64], h: f64) {
        let n = self.n;
        let hh = h / 2.0;
        let (m, k) = (self.m, self.k);
        let mut rhs0: Vec<f64> = (0..n).map(|i| sum(&m[i * n..(i + 1) * n], &self.v) + hh * force[i]).collect();
        let mut a0: Vec<f64> = (0..n * n).map(|i| m[i] + hh * hh * k[i]).collect();
        let err: Vec<f64> = self.q.iter().zip(&self.set).map(|(q, s)| q - s).collect();
        for i in 0..n {
            let kk = k[i * n + i];
            let qc = self.qcrit[i];
            let th = f64::tanh(err[i] / qc);
            let sech2 = 1.0 - th * th;
            let over = (self.q[i].abs() - 0.65).max(0.0);
            let stop_f = sign(self.q[i]) * 80.0 * kk * over * over;
            let stop_k = 160.0 * kk * over;
            let soft = 0.85 * kk * (qc * th - err[i]) + stop_f;
            rhs0[i] -= hh * (sum(&k[i * n..(i + 1) * n], &err) + soft);
            a0[i * n + i] += hh * self.drag[i] + hh * hh * (0.85 * kk * (sech2 - 1.0) + stop_k);
        }
        let kt: Vec<f64> = (0..n).map(|i| k[i * n + i] * 1.5).collect();
        let contact = self.contact;
        // None: no friction. Some(0): stuck. Some(+-1): slipping.
        let status = |i: usize, qi: f64, slip: &[f64]| -> Option<f64> {
            if contact[i] <= 0.0 { return None; }
            let f = kt[i] * (qi - slip[i]);
            Some(if f.abs() < contact[i] { 0.0 } else { sign(f) })
        };
        let mut state: Vec<Option<f64>> = (0..n).map(|i| status(i, self.q[i], &self.slip)).collect();
        let mut next = vec![0.0; n];
        let mut a = vec![0.0; n * n];
        for _ in 0..8 {
            a.copy_from_slice(&a0);
            next.copy_from_slice(&rhs0);
            for i in 0..n {
                match state[i] {
                    Some(s) if s == 0.0 => {
                        next[i] -= hh * (kt[i] * (self.q[i] - self.slip[i]));
                        a[i * n + i] += hh * hh * kt[i];
                    }
                    Some(s) => next[i] -= hh * s * contact[i],
                    None => {}
                }
            }
            solve(&mut a, &mut next);
            let mut changed = false;
            for i in 0..n {
                let want = status(i, self.q[i] + hh * next[i], &self.slip);
                if want != state[i] {
                    state[i] = want;
                    changed = true;
                }
            }
            if !changed { break; }
        }
        for i in 0..n {
            if let Some(s) = state[i] {
                if s != 0.0 { self.slip[i] = self.q[i] + h * next[i] - (s * contact[i]) / kt[i]; }
            }
        }
        for i in 0..n {
            self.q[i] += h * next[i];
            self.v[i] = 2.0 * next[i] - self.v[i];
            if self.q[i].abs() > 1.1 {
                self.q[i] = sign(self.q[i]) * 1.1;
                self.v[i] *= 0.2;
            }
            if self.twist[i] == 0.0 {
                let over = self.q[i] - self.set[i];
                self.set[i] = (self.set[i]
                    + sign(over) * (over.abs() - self.qcrit[i]).max(0.0) * (1.0 - f64::exp(-h * 3.0)))
                .min(0.65)
                .max(-0.65);
            }
        }
    }
}

/// Cholesky solve in place; `x` holds the right-hand side on entry.
fn solve(a: &mut [f64], x: &mut [f64]) {
    let n = x.len();
    for i in 0..n {
        for j in 0..=i {
            let mut v = a[i * n + j];
            for k in 0..j { v -= a[i * n + k] * a[j * n + k]; }
            a[i * n + j] = if i == j { v.sqrt() } else { v / a[j * n + j] };
        }
        for j in 0..i { x[i] -= a[i * n + j] * x[j]; }
        x[i] /= a[i * n + i];
    }
    for i in (0..n).rev() {
        for j in i + 1..n { x[i] -= a[j * n + i] * x[j]; }
        x[i] /= a[i * n + i];
    }
}

/// Gaussian elimination with partial pivoting for the rigid-body system.
fn solve6(mut m: [[f64; 7]; 6]) -> [f64; 6] {
    for c in 0..6 {
        let mut piv = c;
        for r in c + 1..6 {
            if m[r][c].abs() > m[piv][c].abs() { piv = r; }
        }
        m.swap(c, piv);
        for r in c + 1..6 {
            let f = m[r][c] / m[c][c];
            for k in c..=6 { m[r][k] -= f * m[c][k]; }
        }
    }
    let mut x = [0.0; 6];
    for r in (0..6).rev() {
        let mut v = m[r][6];
        for k in r + 1..6 { v -= m[r][k] * x[k]; }
        x[r] = v / m[r][r];
    }
    x
}

type State = [f64; 13];

fn rate(sheet: &Sheet, s: &State, wind: V3, force: V3, moment: V3) -> State {
    let [_, _, _, u, v, w, a, i, j, k, p, q, r] = *s;
    let rot = transform([a, i, j, k]);
    let omega = [p, q, r];
    let vr = transpose(&rot, [u - wind[0], v - wind[1], w - wind[2]]);
    let m = sheet.mass;
    let gb = transpose(&rot, [0.0, 0.0, 9.81 * m]);
    let f = sub(add(force, gb), mul(cross(omega, vr), m));
    let mo = sub(moment, cross(omega, apply(&sheet.inertia, omega)));
    let mut sys = [[0.0; 7]; 6];
    for r6 in 0..6 {
        for c6 in 0..6 {
            let rigid = if r6 < 3 && c6 < 3 {
                if r6 == c6 { m } else { 0.0 }
            } else if r6 >= 3 && c6 >= 3 {
                sheet.inertia[r6 - 3][c6 - 3]
            } else {
                0.0
            };
            sys[r6][c6] = sheet.added[r6 * 6 + c6] + rigid;
        }
        sys[r6][6] = if r6 < 3 { f[r6] } else { mo[r6 - 3] };
    }
    let sol = solve6(sys);
    let wb = transpose(&rot, wind);
    let lin = [sol[0], sol[1], sol[2]];
    let acc = apply(&rot, add(sub(lin, cross(omega, wb)), cross(omega, add(vr, wb))));
    [
        u, v, w, acc[0], acc[1], acc[2],
        -(i * p + j * q + k * r) / 2.0,
        (a * p + j * r - k * q) / 2.0,
        (a * q + k * p - i * r) / 2.0,
        (a * r + i * q - j * p) / 2.0,
        sol[3], sol[4], sol[5],
    ]
}

fn advance(s: &State, k: &State, h: f64) -> State {
    let mut out: State = std::array::from_fn(|i| s[i] + k[i] * h);
    let norm = hypot(&out[6..10]);
    for x in &mut out[6..10] { *x /= norm; }
    out
}

fn ceiling_impulse(sheet: &Sheet, s: &mut State, rot: &M3, rc: V3, e: f64, mu: f64) -> bool {
    let v = [s[3], s[4], s[5]];
    let omega = [s[10], s[11], s[12]];
    let vc = add(v, apply(rot, cross(omega, rc)));
    if vc[2] >= 0.0 { return false; }
    let n = [0.0, 0.0, 1.0];
    let nb = transpose(rot, n);
    let k = 1.0 / sheet.mass + dot(nb, cross(apply(&sheet.inverse, cross(rc, nb)), rc));
    let jn = (-(1.0 + e) * vc[2]) / k;
    let vt = [vc[0], vc[1], 0.0];
    let speed = hypot(&vt);
    let jt = if speed > 1e-9 { (mu * jn).min(speed * sheet.mass) } else { 0.0 };
    let j = add(mul(n, jn), if speed > 1e-9 { mul(vt, -jt / speed) } else { [0.0; 3] });
    let dv = mul(j, 1.0 / sheet.mass);
    let dw = apply(&sheet.inverse, cross(rc, transpose(rot, j)));
    for i in 0..3 {
        s[3 + i] += dv[i];
        s[10 + i] += dw[i];
    }
    true
}

#[derive(Clone)]
struct Point { t: f64, pos: V3, flex: Vec<f64>, clearance: f64, hit: bool }

/// What the judge reads from a path, built up point by point.
#[derive(Default)]
struct Summary { count: usize, peak: f64, max_q: f64, max_tip: f64, hit: bool, path: Vec<f64> }

impl Summary {
    fn push(&mut self, sheet: &Sheet, p: &Point) {
        self.peak = self.peak.max(-p.pos[2]);
        self.hit |= p.hit;
        if self.count % 4 == 0 {
            for q in &p.flex { self.max_q = self.max_q.max(q.abs()); }
            let n = sheet.n;
            for side in 0..2 {
                let tip = -1000.0 * sum(&sheet.tips[side * n..(side + 1) * n], &p.flex);
                self.max_tip = self.max_tip.max(tip.abs());
            }
        }
        self.count += 1;
        self.path.extend_from_slice(&p.pos);
    }
}

/// Returns [status, x, y, t, ceiling hit, peak height, max flex, max tip mm, points, x y z per point].
/// Status 1 is a non-finite trajectory, 2 no touchdown.
fn fly(input: &[f64]) -> Vec<f64> {
    let mut r = Reader(input);
    let (speed, angle, offset, wind, bank, height) = (r.one(), r.one(), r.one(), r.one(), r.one(), r.one());
    let (dt, max_time, ceiling, restitution, friction, zero_lift) = (r.one(), r.one(), r.one(), r.one(), r.one(), r.one());
    let mut sheet = Sheet::read(&mut r);
    let wind = [0.0, wind, 0.0];
    let theta = ((angle + offset) * RAD + zero_lift) / 2.0;
    let phi = (bank * RAD) / 2.0;
    let mut s: State = [
        0.0, 0.0, -height,
        speed * f64::cos(angle * RAD), 0.0, -speed * f64::sin(angle * RAD),
        f64::cos(theta) * f64::cos(phi), f64::cos(theta) * f64::sin(phi),
        f64::sin(theta) * f64::cos(phi), -f64::sin(theta) * f64::sin(phi),
        0.0, 0.0, 0.0,
    ];
    let mut out = Summary::default();
    let mut prev: Option<Point> = None;
    let mut near: Vec<(f64, V3)> = Vec::new();
    let n = sheet.n;
    let mut i = 0usize;
    while i as f64 * dt <= max_time {
        let rot = transform([s[6], s[7], s[8], s[9]]);
        let flex = sheet.q.clone();
        let airflow = |sheet: &mut Sheet, state: &State| {
            let m = transform([state[6], state[7], state[8], state[9]]);
            let vel = transpose(&m, [state[3] - wind[0], state[4] - wind[1], state[5] - wind[2]]);
            sheet.flow(vel, [state[10], state[11], state[12]], dt / 2.0, -state[2])
        };
        let (force, moment) = airflow(&mut sheet, &s);
        let mut k = rate(&sheet, &s, wind, force, moment);
        let mut clearance = -s[2];
        let mut top = -s[2];
        near.clear();
        for point in sheet.coords.chunks_exact(4 + n) {
            let p = [point[0], point[1], point[2]];
            let skin = point[3];
            let z = sum(&point[4..], &flex);
            let altitude = -s[2] - dot(rot[2], p) - rot[2][2] * z;
            clearance = clearance.min(altitude - skin);
            if altitude + skin > top { top = altitude + skin; }
            if altitude + skin >= ceiling - CONTACT_BAND { near.push((altitude + skin, [p[0], p[1], p[2] + z])); }
        }
        let mut point = Point { t: i as f64 * dt, pos: [s[0], s[1], s[2]], flex, clearance, hit: false };
        if !(clearance + top).is_finite() { return vec![1.0]; }
        if top >= ceiling {
            let excess = top - ceiling;
            s[2] += excess;
            point.pos = [s[0], s[1], s[2]];
            point.clearance = clearance - excess;
            let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for (h, p) in &near {
                if *h < top - CONTACT_BAND { continue; }
                for c in 0..3 {
                    lo[c] = lo[c].min(p[c]);
                    hi[c] = hi[c].max(p[c]);
                }
            }
            let rc = if lo[0] <= hi[0] { std::array::from_fn(|c| (lo[c] + hi[c]) / 2.0) } else { [0.0; 3] };
            if ceiling_impulse(&sheet, &mut s, &rot, rc, restitution, friction) { point.hit = true; }
            k = rate(&sheet, &s, wind, force, moment);
        }
        if i != 0 && clearance <= 0.0 {
            let a = prev.as_ref().unwrap();
            let u = a.clearance / (a.clearance - point.clearance);
            let mix = |x: f64, y: f64| x + (y - x) * u;
            let end = Point {
                t: mix(a.t, point.t),
                pos: std::array::from_fn(|c| mix(a.pos[c], point.pos[c])),
                flex: a.flex.iter().zip(&point.flex).map(|(&x, &y)| mix(x, y)).collect(),
                clearance: 0.0,
                hit: false,
            };
            out.push(&sheet, &end);
            let mut result = vec![0.0, end.pos[0], end.pos[1], end.t, f64::from(out.hit), out.peak, out.max_q, out.max_tip, out.count as f64];
            result.append(&mut out.path);
            return result;
        }
        out.push(&sheet, &point);
        prev = Some(point);
        let mid = advance(&s, &k, dt * 0.5);
        let (force, moment) = airflow(&mut sheet, &mid);
        let k_mid = rate(&sheet, &mid, wind, force, moment);
        s = advance(&s, &k_mid, dt);
        i += 1;
    }
    vec![2.0]
}

// Memory hand-off with JavaScript. One input and one output buffer per instance.
static mut INPUT: Vec<f64> = Vec::new();
static mut OUTPUT: Vec<f64> = Vec::new();

#[no_mangle]
pub extern "C" fn input(len: usize) -> *mut f64 {
    // Safety: a WebAssembly instance runs on one thread, and JavaScript fills this before `run`.
    let buf = unsafe { &mut *std::ptr::addr_of_mut!(INPUT) };
    buf.resize(len, 0.0);
    buf.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn run() -> *const f64 {
    // Safety: single-threaded; the result is read before the next call.
    unsafe {
        let out = &mut *std::ptr::addr_of_mut!(OUTPUT);
        *out = fly(&*std::ptr::addr_of!(INPUT));
        out.as_ptr()
    }
}
