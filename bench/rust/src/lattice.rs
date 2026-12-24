//! Port of `influence` in sim/vlm.js, the vortex-lattice solve done once per design. It uses the same
//! operations in the same order, so the result is the same to the last bit.

use crate::{hypot, Reader, V3};
use std::cmp::Ordering;

const WING: f64 = 0.5;
const STRIPS: usize = 24;
const CHORD: usize = 8;
const FAR: f64 = 50.0;

type Tri = [V3; 3];

struct Patch<'a> {
    r: V3,
    n: V3,
    a: f64,
    tris: Vec<&'a [f64]>,
}

#[derive(Clone, Copy)]
struct Station {
    y: f64,
    le: f64,
    te: f64,
    z: f64,
}

fn section(tris: &[Tri], y: f64) -> Option<Station> {
    let (mut le, mut te) = (f64::NEG_INFINITY, f64::INFINITY);
    let (mut sx, mut sz, mut sxx, mut sxz, mut n) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for t in tris {
        for i in 0..3 {
            let (a, b) = (t[i], t[(i + 1) % 3]);
            if (a[1] - y) * (b[1] - y) > 0.0 || a[1] == b[1] { continue; }
            let s = (y - a[1]) / (b[1] - a[1]);
            let x = a[0] + s * (b[0] - a[0]);
            let z = a[2] + s * (b[2] - a[2]);
            le = le.max(x);
            te = te.min(x);
            sx += x;
            sz += z;
            sxx += x * x;
            sxz += x * z;
            n += 1.0;
        }
    }
    if n < 2.0 || le - te < 1e-3 { return None; }
    let mx: f64 = sx / n;
    let vx = sxx / n - mx * mx;
    let k = if vx > 1e-9 { (sxz / n - (sx / n) * (sz / n)) / vx } else { 0.0 };
    Some(Station { y, le, te, z: sz / n + k * (le - sx / n) })
}

fn stations(tris: &[Tri], side: f64) -> Vec<Station> {
    let half: Vec<Tri> = tris.iter().filter(|t| side * (t[0][1] + t[1][1] + t[2][1]) > 0.0).copied().collect();
    if half.is_empty() { return Vec::new(); }
    let ys = half.iter().flat_map(|t| t.iter().map(|p| side * p[1]));
    let y0 = ys.clone().fold(f64::INFINITY, f64::min).max(0.0);
    let y1 = ys.fold(f64::NEG_INFINITY, f64::max);
    let mut found: Vec<Station> = (0..=3 * STRIPS)
        .filter_map(|i| section(&half, side * (y0 + 1e-4 + ((y1 - y0 - 2e-4) * i as f64) / (3 * STRIPS) as f64)))
        .collect();
    if found.len() < 2 { return Vec::new(); }
    let big = found.iter().map(|s| s.le - s.te).fold(f64::NEG_INFINITY, f64::max);
    let mut first = 0;
    while found.len() - first > 2 && found[first].le - found[first].te < 0.5 * big { first += 1; }
    found.drain(..first);
    found.insert(0, Station { y: 0.0, ..found[0] });
    let y_end = found[found.len() - 1].y.abs();
    (0..=STRIPS)
        .map(|i| {
            let y = (y_end * i as f64) / STRIPS as f64;
            let mut j = 1;
            while j < found.len() - 1 && found[j].y.abs() < y { j += 1; }
            let (a, b) = (found[j - 1], found[j]);
            let (ya, yb) = (a.y.abs(), b.y.abs());
            let f = if yb > ya { ((y - ya) / (yb - ya)).max(0.0).min(1.0) } else { 0.0 };
            let mix = |a: f64, b: f64| a + f * (b - a);
            Station { y: side * y, le: mix(a.le, b.le), te: mix(a.te, b.te), z: mix(a.z, b.z) }
        })
        .collect()
}

struct Panel {
    bound: [V3; 2],
    ctrl: V3,
    n: V3,
    area: f64,
}

fn lerp(p: V3, q: V3, f: f64) -> V3 {
    std::array::from_fn(|i| p[i] + f * (q[i] - p[i]))
}

fn panels(st: &[Station], out: &mut Vec<Panel>) {
    let mut ordered = st.to_vec();
    if st[st.len() - 1].y < 0.0 { ordered.reverse(); }
    for pair in ordered.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let at = |s: Station, f: f64| [s.le - f * (s.le - s.te), s.y, s.z];
        for c in 0..CHORD {
            let (f0, f1) = (c as f64 / CHORD as f64, (c + 1) as f64 / CHORD as f64);
            let p = [at(a, f0), at(b, f0), at(b, f1), at(a, f1)];
            let bound = [lerp(p[0], p[3], 0.25), lerp(p[1], p[2], 0.25)];
            let ctrl = lerp(lerp(p[0], p[3], 0.75), lerp(p[1], p[2], 0.75), 0.5);
            let d1: V3 = std::array::from_fn(|i| p[2][i] - p[0][i]);
            let d2: V3 = std::array::from_fn(|i| p[1][i] - p[3][i]);
            let mut n = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
            let area = hypot(&n) / 2.0;
            if n[2] > 0.0 { n = [-n[0], -n[1], -n[2]]; }
            let len = hypot(&n);
            out.push(Panel { bound, ctrl, n: [n[0] / len, n[1] / len, n[2] / len], area });
        }
    }
}

fn segment(p: V3, a: V3, b: V3, out: &mut V3) {
    let (x1, y1, z1) = (p[0] - a[0], p[1] - a[1], p[2] - a[2]);
    let (x2, y2, z2) = (p[0] - b[0], p[1] - b[1], p[2] - b[2]);
    let (cx, cy, cz) = (y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2);
    let cc = cx * cx + cy * cy + cz * cz;
    let (l1, l2) = (hypot(&[x1, y1, z1]), hypot(&[x2, y2, z2]));
    if cc < 1e-14 || l1 < 1e-9 || l2 < 1e-9 { return; }
    let k = ((b[0] - a[0]) * (x1 / l1 - x2 / l2) + (b[1] - a[1]) * (y1 / l1 - y2 / l2) + (b[2] - a[2]) * (z1 / l1 - z2 / l2))
        / (4.0 * std::f64::consts::PI * cc);
    out[0] += k * cx;
    out[1] += k * cy;
    out[2] += k * cz;
}

/// row -= f * other
fn subtract(row: &mut [f64], other: &[f64], f: f64) {
    for (x, y) in row.iter_mut().zip(other) { *x -= f * y; }
}

/// LU factorisation with partial pivoting; returns the row order.
fn lu(a: &mut [f64], n: usize) -> Vec<usize> {
    let mut piv: Vec<usize> = (0..n).collect();
    for i in 0..n {
        let mut m = i;
        for r in i + 1..n {
            if a[r * n + i].abs() > a[m * n + i].abs() { m = r; }
        }
        if m != i {
            for c in 0..n { a.swap(i * n + c, m * n + c); }
            piv.swap(i, m);
        }
        let (head, tail) = a.split_at_mut((i + 1) * n);
        let top = &head[i * n..];
        for row in tail.chunks_exact_mut(n) {
            row[i] /= top[i];
            let f = row[i];
            if f != 0.0 { subtract(&mut row[i + 1..], &top[i + 1..], f); }
        }
    }
    piv
}

/// Solves all right-hand sides together. `x` is n rows of `m` values, already in pivot order.
/// Each column sees the same operations in the same order as solving it alone.
fn solve_all(a: &[f64], x: &mut [f64], n: usize, m: usize) {
    for i in 0..n {
        let (done, rest) = x.split_at_mut(i * m);
        for c in 0..i { subtract(&mut rest[..m], &done[c * m..(c + 1) * m], a[i * n + c]); }
    }
    for i in (0..n).rev() {
        let (head, tail) = x.split_at_mut((i + 1) * m);
        let row = &mut head[i * m..];
        for c in i + 1..n { subtract(row, &tail[(c - i - 1) * m..(c - i) * m], a[i * n + c]); }
        for v in row.iter_mut() { *v /= a[i * n + i]; }
    }
}

fn inside(t: &[f64], x: f64, y: f64) -> bool {
    let d = |a: usize, b: usize| {
        (t[3 * b] - t[3 * a]) * (y - t[3 * a + 1]) - (t[3 * b + 1] - t[3 * a + 1]) * (x - t[3 * a])
    };
    let (d1, d2, d3) = (d(0, 1), d(1, 2), d(2, 0));
    !((d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12) && (d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12))
}

/// Input: patch count, then per patch r[3], n[3], area, triangle count and 9 numbers per triangle.
/// Output: [wing count or 0 if there is no lattice, symmetric, cla, area, wing indices, G by rows].
pub fn influence(input: &[f64]) -> Vec<f64> {
    let mut rd = Reader(input);
    let count = rd.one() as usize;
    let patches: Vec<Patch> = (0..count)
        .map(|_| {
            let (r, n, a) = (rd.v3(), rd.v3(), rd.one());
            let tris = (0..rd.one() as usize).map(|_| rd.take(9)).collect();
            Patch { r, n, a, tris }
        })
        .collect();
    let wing: Vec<usize> = (0..count).filter(|&i| patches[i].n[2].abs() > WING).collect();
    let raw: Vec<Tri> = wing
        .iter()
        .flat_map(|&i| patches[i].tris.iter().map(|t| [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]]))
        .collect();
    if raw.is_empty() { return vec![0.0]; }
    let yy = raw.iter().flat_map(|t| t.iter().map(|q| q[1]));
    let ym = (yy.clone().fold(f64::INFINITY, f64::min) + yy.fold(f64::NEG_INFINITY, f64::max)) / 2.0;
    let tris: Vec<Tri> = raw.iter().map(|t| t.map(|q| [q[0], q[1] - ym, q[2]])).collect();
    let mut right = stations(&tris, 1.0);
    let mut left = stations(&tris, -1.0);
    if right.len() < 2 || left.len() < 2 { return vec![0.0]; }
    let tip = right[right.len() - 1].y.abs();
    let symmetric = (0..16).map(|i| ((i as f64 + 0.5) / 16.0) * tip).all(|y| match (section(&tris, y), section(&tris, -y)) {
        (Some(r), Some(l)) => (l.le - r.le).abs() < 1e-6 && (l.te - r.te).abs() < 1e-6 && (l.z - r.z).abs() < 1e-6,
        (r, l) => r.is_none() && l.is_none(),
    });
    if symmetric {
        let mean = |a: f64, b: f64| (a + b) / 2.0;
        right = right
            .iter()
            .zip(&left)
            .map(|(s, l)| Station { y: mean(s.y, -l.y), le: mean(s.le, l.le), te: mean(s.te, l.te), z: mean(s.z, l.z) })
            .collect();
        left = right.iter().map(|s| Station { y: -s.y, ..*s }).collect();
    }
    let mut lattice = Vec::new();
    panels(&left, &mut lattice);
    panels(&right, &mut lattice);
    let n = lattice.len();
    let m = wing.len();

    let mut order: Vec<usize> = (0..m).collect();
    order.sort_by(|&a, &b| {
        let (a, b) = (&patches[wing[a]], &patches[wing[b]]);
        let by = |x: f64, y: f64| x.partial_cmp(&y).unwrap_or(Ordering::Equal);
        by(b.a, a.a)
            .then_with(|| by(a.r[0], b.r[0]))
            .then_with(|| by((a.r[1] - ym).abs(), (b.r[1] - ym).abs()))
            .then_with(|| by(a.r[2], b.r[2]))
    });
    let owner = |x: f64, y: f64| -> usize {
        let yy = y + ym;
        for &o in &order {
            if patches[wing[o]].tris.iter().any(|t| inside(t, x, yy)) { return o; }
        }
        let (mut best, mut gap) = (0, f64::INFINITY);
        for &o in &order {
            let r = patches[wing[o]].r;
            let (dx, dy) = (r[0] - x, r[1] - yy);
            let d = dx * dx + dy * dy;
            if d < gap - 1e-15 {
                gap = d;
                best = o;
            }
        }
        best
    };
    let ctrl_owner: Vec<usize> = lattice.iter().map(|p| owner(p.ctrl[0], p.ctrl[1])).collect();
    let load_owner: Vec<usize> = lattice
        .iter()
        .map(|p| owner((p.bound[0][0] + p.bound[1][0]) / 2.0, (p.bound[0][1] + p.bound[1][1]) / 2.0))
        .collect();

    let mut a = vec![0.0; n * n];
    for i in 0..n {
        let (cp, normal) = (lattice[i].ctrl, lattice[i].n);
        for j in 0..n {
            let [ba, bb] = lattice[j].bound;
            let mut v = [0.0; 3];
            segment(cp, [ba[0] - FAR, ba[1], ba[2]], ba, &mut v);
            segment(cp, ba, bb, &mut v);
            segment(cp, bb, [bb[0] - FAR, bb[1], bb[2]], &mut v);
            a[i * n + j] = v[0] * normal[0] + v[1] * normal[1] + v[2] * normal[2];
        }
    }
    let piv = lu(&mut a, n);
    let unit_load: Vec<f64> = lattice
        .iter()
        .map(|p| {
            let [ba, bb] = p.bound;
            let dl = [bb[0] - ba[0], bb[1] - ba[1], bb[2] - ba[2]];
            0.0 * p.n[0] + 2.0 * dl[2] * p.n[1] + -2.0 * dl[1] * p.n[2]
        })
        .collect();
    let ratio = |k: usize, o: usize| lattice[k].n[2] / patches[wing[o]].n[2];
    // One right-hand side per wing patch that has a control point: a unit flow angle on it.
    let active: Vec<usize> = (0..m).filter(|&j| (0..n).any(|k| ctrl_owner[k] == j && -ratio(k, j) != 0.0)).collect();
    let cols = active.len();
    let mut x = vec![0.0; n * cols];
    for (row, &k) in piv.iter().enumerate() {
        for (c, &j) in active.iter().enumerate() {
            if ctrl_owner[k] == j { x[row * cols + c] = -ratio(k, j); }
        }
    }
    if cols > 0 { solve_all(&a, &mut x, n, cols); }
    let mut g = vec![0.0; m * m];
    for (c, &j) in active.iter().enumerate() {
        for k in 0..n {
            let o = load_owner[k];
            g[o * m + j] += (x[k * cols + c] * unit_load[k] * ratio(k, o)) / patches[wing[o]].a;
        }
    }
    let mut total = 0.0;
    for i in 0..m {
        for j in 0..m {
            total += g[i * m + j] * patches[wing[i]].n[2] * patches[wing[j]].n[2] * patches[wing[i]].a;
        }
    }
    if total < 0.0 {
        for v in g.iter_mut() { *v = -*v; }
    }
    let area = lattice.iter().fold(0.0, |s, p| s + p.area * p.n[2].abs());
    let mut out = vec![m as f64, f64::from(symmetric), total.abs() / area, area];
    out.extend(wing.iter().map(|&i| i as f64));
    out.extend_from_slice(&g);
    out
}
