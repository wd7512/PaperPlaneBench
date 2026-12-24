// PaperPlaneBench Simulation Judge (v4.0)
// 3 Core Tracks + 4 Challenge Tracks, rich aero diagnostics
// (CG-area offset, range/peak, lateral drift, ceiling hits, buckling), and failure taxonomy.

import { compileSubmission } from "./schema.js";
import { paper, tips } from "../sim/paper.js";
import { fly } from "#flight"; // Rust if built, else sim/panelFlight.js. See bench/rust.

export const SIM_VERSION = "paperplanebench-v4.2";

export const TRACKS = {
  // --- 3 CORE TRACKS ---
  cruiser: {
    id: "cruiser",
    group: "core",
    label: "Everyday Cruiser (80 gsm)",
    brief: "Maximize mean distance on standard 80 gsm A4 at everyday hand-throw speeds (10-12 m/s, 10-14 deg, light crosswind).",
    metric: "dist",
    unit: "m",
    options: { refined: true, realistic: true, gsm: 80, microns: 102, humidity: 0.45 },
    flight: { height: 1.6, maxTime: 18, offset: 2.5 },
    throws: [
      { speed: 10.0, angle: 10, wind: -0.4 }, { speed: 10.0, angle: 10, wind: 0.4 },
      { speed: 10.0, angle: 14, wind: -0.4 }, { speed: 10.0, angle: 14, wind: 0.4 },
      { speed: 11.0, angle: 10, wind: -0.3 }, { speed: 11.0, angle: 10, wind: 0.3 },
      { speed: 11.0, angle: 14, wind: -0.3 }, { speed: 11.0, angle: 14, wind: 0.3 },
      { speed: 12.0, angle: 10, wind: -0.5 }, { speed: 12.0, angle: 10, wind: 0.5 },
      { speed: 12.0, angle: 14, wind: -0.5 }, { speed: 12.0, angle: 14, wind: 0.5 },
    ],
    dartRef: 13.1,
    champRef: 19.7,
  },
  wr_distance: {
    id: "wr_distance",
    group: "core",
    label: "World-Record Distance (100 gsm)",
    stallCheck: false, // 28-34 m/s launches at 34-42 deg always climb far above the 2.8 m threshold
    brief: "Maximize mean distance on stiff 100 gsm A4 at athletic world-record launch speeds (28-34 m/s, 34-42 deg) with wing buckling reported as a diagnostic.",
    metric: "dist",
    unit: "m",
    options: { refined: true, realistic: true, gsm: 100, microns: 120, humidity: 0.45 },
    flight: { height: 1.8, maxTime: 28, offset: 1.0 },
    throws: [
      { speed: 28.0, angle: 34, wind: -0.3 }, { speed: 28.0, angle: 34, wind: 0.3 },
      { speed: 28.0, angle: 42, wind: -0.3 }, { speed: 28.0, angle: 42, wind: 0.3 },
      { speed: 31.0, angle: 34, wind: -0.4 }, { speed: 31.0, angle: 34, wind: 0.4 },
      { speed: 31.0, angle: 42, wind: -0.4 }, { speed: 31.0, angle: 42, wind: 0.4 },
      { speed: 34.0, angle: 34, wind: -0.5 }, { speed: 34.0, angle: 34, wind: 0.5 },
      { speed: 34.0, angle: 42, wind: -0.5 }, { speed: 34.0, angle: 42, wind: 0.5 },
    ],
    dartRef: 11.6,
    champRef: 49.6,
  },
  hang_time: {
    id: "hang_time",
    group: "core",
    label: "Hang-Time Glider (80 gsm)",
    brief: "Maximize mean flight duration (seconds aloft) on 80 gsm A4 pitched steeply upward (14-16 m/s, 68-76 deg).",
    metric: "dur",
    unit: "s",
    stallCheck: false, // a steep climb is the task
    options: { refined: true, realistic: true, gsm: 80, microns: 102, humidity: 0.45 },
    flight: { height: 1.8, maxTime: 28, offset: 2.0 },
    throws: [
      { speed: 14.0, angle: 68, wind: -0.3 }, { speed: 14.0, angle: 68, wind: 0.3 },
      { speed: 14.0, angle: 76, wind: -0.3 }, { speed: 14.0, angle: 76, wind: 0.3 },
      { speed: 15.0, angle: 68, wind: -0.4 }, { speed: 15.0, angle: 68, wind: 0.4 },
      { speed: 15.0, angle: 76, wind: -0.4 }, { speed: 15.0, angle: 76, wind: 0.4 },
      { speed: 16.0, angle: 68, wind: -0.5 }, { speed: 16.0, angle: 68, wind: 0.5 },
      { speed: 16.0, angle: 76, wind: -0.5 }, { speed: 16.0, angle: 76, wind: 0.5 },
    ],
    dartRef: 2.8,
    champRef: 8.2,
  },

  // --- 4 CHALLENGE TRACKS ---
  ceiling_cap: {
    id: "ceiling_cap",
    group: "challenge",
    label: "Indoor Ceiling Cap (≤ 2.8m)",
    brief: "Maximize flat glide distance inside a low-ceiling hallway (ceiling at 2.8m — the plane bounces off it, losing speed and often stalling). Launched at 11-13 m/s, 4-8 deg.",
    metric: "dist",
    unit: "m",
    ceilingM: 2.8,
    options: { refined: true, realistic: true, gsm: 80, microns: 102, humidity: 0.45 },
    flight: { height: 1.6, maxTime: 18, offset: 1.5 },
    throws: [
      { speed: 11.0, angle: 4, wind: 0 }, { speed: 11.0, angle: 8, wind: 0 },
      { speed: 12.0, angle: 4, wind: -0.2 }, { speed: 12.0, angle: 4, wind: 0.2 },
      { speed: 12.0, angle: 8, wind: -0.2 }, { speed: 12.0, angle: 8, wind: 0.2 },
      { speed: 13.0, angle: 4, wind: 0 }, { speed: 13.0, angle: 8, wind: 0 },
    ],
    dartRef: 14.2,
    champRef: 21.5,
  },
  crosswind: {
    id: "crosswind",
    group: "challenge",
    label: "Crosswind Corridor (2.5 m/s)",
    brief: "Fly straight downrange in a heavy 2.5 m/s crosswind (12-14 m/s, 10-14 deg). Score penalizes lateral drift: effectiveDist = max(0, x - 0.5 * |y|).",
    metric: "effectiveDist",
    unit: "m",
    // Any glider drifts with the moving air, about wind speed times flight time. A penalty of 0.5
    // rewards holding a straight course without making that unavoidable drift outweigh the distance.
    driftPenalty: 0.5,
    options: { refined: true, realistic: true, gsm: 80, microns: 102, humidity: 0.45 },
    flight: { height: 1.6, maxTime: 18, offset: 2.0 },
    throws: [
      { speed: 12.0, angle: 10, wind: -2.5 }, { speed: 12.0, angle: 10, wind: 2.5 },
      { speed: 12.0, angle: 14, wind: -2.5 }, { speed: 12.0, angle: 14, wind: 2.5 },
      { speed: 14.0, angle: 10, wind: -2.5 }, { speed: 14.0, angle: 10, wind: 2.5 },
      { speed: 14.0, angle: 14, wind: -2.5 }, { speed: 14.0, angle: 14, wind: 2.5 },
    ],
    dartRef: 11.2,
    champRef: 17.5,
  },
  tail_payload: {
    id: "tail_payload",
    group: "challenge",
    label: "Tail Paperclip Payload (+0.5g)",
    brief: "A 0.5g paperclip is clipped near the tail (+80 mm aft of sheet center), shifting CG rearward. Redesign nose weight/sweep to fly far at 11-13 m/s, 10-14 deg without stalling!",
    metric: "dist",
    unit: "m",
    payload: { massKg: 0.0005, xBodyM: -0.08 }, // -x in body frame is toward tail
    options: { refined: true, realistic: true, gsm: 80, microns: 102, humidity: 0.45 },
    flight: { height: 1.6, maxTime: 18, offset: 2.0 },
    throws: [
      { speed: 11.0, angle: 10, wind: -0.2 }, { speed: 11.0, angle: 10, wind: 0.2 },
      { speed: 11.0, angle: 14, wind: -0.2 }, { speed: 11.0, angle: 14, wind: 0.2 },
      { speed: 13.0, angle: 10, wind: -0.2 }, { speed: 13.0, angle: 10, wind: 0.2 },
      { speed: 13.0, angle: 14, wind: -0.2 }, { speed: 13.0, angle: 14, wind: 0.2 },
    ],
    dartRef: 14.3,
    champRef: 21.4,
  },
  humid_thin: {
    id: "humid_thin",
    group: "challenge",
    label: "Humid Thin Paper (60g · 85% RH)",
    brief: "Fly far at 15-18 m/s (14-20 deg) using floppy 60 gsm paper (76 um) at 85% relative humidity — wide thin wings will buckle unless structurally stiffened!",
    metric: "dist",
    unit: "m",
    options: { refined: true, realistic: true, gsm: 60, microns: 76, humidity: 0.85 },
    flight: { height: 1.6, maxTime: 18, offset: 2.0 },
    throws: [
      { speed: 15.0, angle: 14, wind: -0.3 }, { speed: 15.0, angle: 14, wind: 0.3 },
      { speed: 15.0, angle: 20, wind: -0.3 }, { speed: 15.0, angle: 20, wind: 0.3 },
      { speed: 18.0, angle: 14, wind: -0.3 }, { speed: 18.0, angle: 14, wind: 0.3 },
      { speed: 18.0, angle: 20, wind: -0.3 }, { speed: 18.0, angle: 20, wind: 0.3 },
    ],
    dartRef: 11.6,
    champRef: 22.5,
  },
};

// dartRef and champRef are the 20- and 100-point anchors from bench/calibration.json.
export const CORE_TRACKS = ["cruiser", "wr_distance", "hang_time"];
export const CHALLENGE_TRACKS = ["ceiling_cap", "crosswind", "tail_payload", "humid_thin"];
export const ALL_TRACKS = [...CORE_TRACKS, ...CHALLENGE_TRACKS];

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function perturbEntry(entry, seed) {
  const rand = seededRand(seed);
  if (entry.d) {
    // Legacy Classic Dart stores keel height in millimetres and dihedral in degrees.
    const d = [...entry.d];
    d[1] += rand() - 0.5;
    d[2] += (rand() - 0.5) * 2.5;
    return { ...entry, d };
  }
  const actions = entry.actions.map((a) => {
    if (a.type === "keel") {
      return { ...a, height: Math.max(0.01, a.height + (rand() - 0.5) * 0.001), angle: a.angle + (rand() - 0.5) * 2.5 };
    }
    return {
      ...a,
      offset: a.offset + (rand() - 0.5) * 0.001,
      angle: Math.abs(a.angle) === 180 ? a.angle : a.angle + (rand() - 0.5) * 2.5,
    };
  });
  return { ...entry, actions };
}

export function stockFor(tracks) {
  if (!Array.isArray(tracks) || !tracks.length || new Set(tracks).size !== tracks.length ||
      tracks.some(id => !ALL_TRACKS.includes(id))) throw Error("Invalid or duplicate tracks");
  return Math.max(...tracks.map(id => TRACKS[id].options.microns));
}

export const FINAL_SEEDS = [null, 4201, 9107];

// Development uses an interior launch angle never used in the final grid.
export function launchGrid(track, quick = false) {
  if (!quick) return track.throws;
  const angles = track.throws.map(t => t.angle);
  const angle = (Math.min(...angles) + Math.max(...angles)) / 2;
  const speed = track.throws.reduce((sum, t) => sum + t.speed, 0) / angles.length;
  const wind = Math.max(...track.throws.map(t => Math.abs(t.wind)));
  return [-wind, wind].map(wind => ({ speed, angle, wind }));
}

// Signed CG to area-centroid distance, a geometric proxy only.
function computeStaticMarginMm(b) {
  let sumA = 0;
  let sumAx = 0;
  for (const p of b.patches || []) {
    const a = p.a || 0;
    sumA += a;
    sumAx += a * (p.r?.[0] || 0);
  }
  if (sumA <= 0) return 0;
  const xAc = sumAx / sumA;
  return +(-xAc * 1000).toFixed(1);
}

export function normalizeScore(val, dartRef, champRef) {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val <= dartRef) return Math.max(0, (val / dartRef) * 20);
  const frac = (val - dartRef) / Math.max(1e-6, champRef - dartRef);
  return Math.max(0, Math.min(100, 20 + frac * 80));
}

// Perturbed copies model build tolerance of a design that already passed the fold audit. They are
// not audited again: a sub-millimetre offset can split coincident creases into slivers that break
// the specification rules without making the copy any harder to fold.
export function evaluateTrack(entry, trackId, { quick = false, keepSamplePath = false } = {}) {
  const track = TRACKS[trackId];
  if (!track) throw new Error(`Unknown track: ${trackId}`);

  const seeds = quick ? [null] : FINAL_SEEDS;
  const throwList = launchGrid(track, quick);
  const trials = [];
  const options = { ...track.options, payload: track.payload };
  let b;
  const dists = [];
  const effDists = [];
  const durs = [];
  const peaks = [];
  const drifts = [];
  let maxTipMm = 0;
  let maxBendRad = 0;
  let stallCount = 0;
  let diveCount = 0;
  let ceilingHits = 0;
  let samplePath = null;

  for (const seed of seeds) {
    const copy = seed === null ? entry : perturbEntry(entry, seed);
    let buildError;
    for (const th of throwList) {
      // Each launch owns its pressure, deformation, slip and plastic state.
      let sh;
      if (!buildError) {
        try {
          sh = paper(copy, options);
        } catch (err) {
          if (seed === null || !/^(Crease misses sheet|Keel misses sheet|A4 mass mismatch|Inertia)$/.test(err.message)) throw err;
          buildError = err.message;
        }
      }
      if (buildError) {
        trials.push({ seed, ...th, error: buildError });
        dists.push(0); effDists.push(0); durs.push(0);
        continue;
      }
      b ??= sh.b;
      const path = fly(sh.b, {
        ceilingM: track.ceilingM,
        ...track.flight,
        speed: th.speed,
        angle: th.angle,
        wind: th.wind,
        sheet: sh,
        dt: 0.001,
      });

      const endIdx = path.length - 1;
      const hitCeiling = path.some(p => p.ceilingHit);
      let peakH = 0;
      let localMaxQ = 0;
      for (let k = 0; k < path.length; k++) {
        const st = path[k];
        peakH = Math.max(peakH, -st.pos[2]);
        if (k % 4 === 0 && st.flex) {
          for (const q of st.flex) if (Math.abs(q) > localMaxQ) localMaxQ = Math.abs(q);
          const [l, r] = tips(sh, st.flex);
          maxTipMm = Math.max(maxTipMm, Math.abs(l), Math.abs(r));
        }
      }
      if (hitCeiling) ceilingHits++;
      if (localMaxQ > maxBendRad) maxBendRad = localMaxQ;

      const end = path[endIdx];
      const dist = Math.max(0, end.pos[0]);
      const drift = Math.abs(end.pos[1]);
      const effDist = track.driftPenalty ? Math.max(0, dist - track.driftPenalty * drift) : dist;
      const dur = end.t;

      if (dur < 1.2 && dist < 8) diveCount++;
      if (track.stallCheck !== false && peakH > 2.8 && dist < peakH * 2.2) stallCount++;
      dists.push(dist);
      effDists.push(effDist);
      durs.push(dur);
      peaks.push(peakH);
      drifts.push(drift);

      trials.push({ seed, ...th, dist, drift, effDist, dur, peakH, hitCeiling });
      if (keepSamplePath && !samplePath) {
        const stride = Math.max(1, Math.floor(endIdx / 80));
        samplePath = [];
        for (let k = 0; k <= endIdx; k += stride) {
          samplePath.push([+path[k].pos[0].toFixed(2), -path[k].pos[2].toFixed(2)]);
        }
        samplePath.push([+end.pos[0].toFixed(2), -end.pos[2].toFixed(2)]);
      }
    }
  }

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const meanDist = avg(dists);
  const bestDist = Math.max(...dists);
  const meanEffDist = avg(effDists);
  const meanDur = avg(durs);
  const bestDur = Math.max(...durs);
  const meanPeak = avg(peaks);
  const meanDrift = avg(drifts);
  const primary =
    track.metric === "dur" ? meanDur : track.metric === "effectiveDist" ? meanEffDist : meanDist;
  const score = normalizeScore(primary, track.dartRef, track.champRef);

  const staticMarginMm = computeStaticMarginMm(b);
  const rangeToPeakRatio = +(meanDist / Math.max(0.5, meanPeak)).toFixed(2);
  const buckled = maxBendRad > 0.55;
  const failures = [];
  const notes = [];
  const flown = peaks.length; // Flag rates exclude copies that failed to build
  const failedBuilds = new Set(trials.filter(t => t.error).map(t => t.seed)).size;
  if (failedBuilds) {
    failures.push("PERTURBATION_FAILED");
    notes.push(`${failedBuilds} perturbed copies could not be built and scored zero.`);
  }

  if (buckled) {
    failures.push("BUCKLED");
    notes.push(`Large deformation flag (tip flex ${maxTipMm.toFixed(0)} mm) — stiffen nose/leading edge or reduce span.`);
  }
  if (ceilingHits > 0) {
    failures.push("CEILING_HIT");
    notes.push(`Hit ${track.ceilingM}m ceiling on ${ceilingHits}/${flown} throws — reduce reflex/camber or pitch trim.`);
  }
  if (diveCount > flown * 0.3) {
    failures.push("NOSEDIVE");
    notes.push(`Short flight (${diveCount}/${flown} throws) — CG-area offset is ${staticMarginMm} mm; add +1.5° to +3.5° reflex or move CG slightly aft.`);
  }
  if (stallCount > flown * 0.3) {
    failures.push("STALLED");
    notes.push(`Possible stall (${stallCount}/${flown} throws) — CG-area offset is ${staticMarginMm} mm; layer more paper near the nose to move CG forward.`);
  }
  // Flag drift well beyond what the air mass alone carries, i.e. turning downwind.
  const airDrift = avg(trials.filter(t => !t.error).map(t => Math.abs(t.wind) * t.dur));
  if (track.driftPenalty && meanDrift > 1.2 * airDrift) {
    failures.push("HIGH_DRIFT");
    notes.push(`Drifted ${meanDrift.toFixed(1)}m sideways in crosswind, more than the ${airDrift.toFixed(1)}m the wind alone carries — increase keel height or reduce dihedral.`);
  }
  if (!notes.length) {
    notes.push(
      score >= 85
        ? `Strong aero balance (CG-area offset ${staticMarginMm} mm, Range/peak=${rangeToPeakRatio}).`
        : `Stable flight (CG-area offset ${staticMarginMm} mm, Range/peak=${rangeToPeakRatio}); refine aspect ratio & reflex trim.`,
    );
  }

  return {
    trackId,
    split: quick ? "development" : "final",
    trials,
    failedBuilds,
    label: track.label,
    metric: track.metric,
    unit: track.unit,
    meanDist: +meanDist.toFixed(2),
    bestDist: +bestDist.toFixed(2),
    meanEffDist: +meanEffDist.toFixed(2),
    meanDur: +meanDur.toFixed(2),
    bestDur: +bestDur.toFixed(2),
    meanPeak: +meanPeak.toFixed(2),
    meanDrift: +meanDrift.toFixed(2),
    ceilingHits,
    rangeToPeakRatio,
    cgAreaOffsetMm: staticMarginMm,
    score: +score.toFixed(1),
    maxTipMm: +maxTipMm.toFixed(1),
    buckled,
    failures,
    wingspanMm: +(b.spans[1] * 1000).toFixed(0),
    areaCm2: +(b.area * 1e4).toFixed(0),
    aspectRatio: +b.ar.toFixed(2),
    massG: +(b.mass * 1000).toFixed(2),
    diagnostics: notes,
    ...(samplePath ? { samplePath } : {}),
  };
}

// advice=false omits the heuristic design suggestions from the feedback text. Measurements
// and failure flags stay. Track results always keep their diagnostics for analysis.
export function judgeSubmission(
  raw,
  { tracks = CORE_TRACKS, meta = {}, quick = false, keepSamplePath = false, advice = true } = {},
) {
  const compiled = compileSubmission(raw, { ...meta, microns: stockFor(tracks) });
  if (!compiled.ok) {
    return {
      ok: false,
      code: compiled.code,
      error: compiled.error,
      compositeScore: 0,
      ...(compiled.entry ? { entry: compiled.entry } : {}),
      tracks: {},
      simVersion: SIM_VERSION,
      feedback: `VALIDATION FAILED [${compiled.code}]: ${compiled.error}. Fix this issue and return valid JSON.`,
    };
  }

  const results = {};
  let sum = 0;
  for (const tid of tracks) {
    results[tid] = evaluateTrack(compiled.entry, tid, { quick, keepSamplePath });
    sum += results[tid].score;
  }
  const compositeScore = +(sum / tracks.length).toFixed(1);

  const lines = [
    `VALID PLANE: "${compiled.entry.name}" (${compiled.entry.landscape ? "Landscape" : "Portrait"} A4, ${compiled.entry.actions.length} folds, ${compiled.entry.maxLayers} ply max, ${compiled.entry.keelMm} mm keel)`,
    `COMPOSITE SCORE: ${compositeScore} / 100`,
  ];
  for (const tid of tracks) {
    const r = results[tid];
    const main =
      r.metric === "dur"
        ? `${r.meanDur}s mean (${r.bestDur}s best)`
        : r.metric === "effectiveDist"
          ? `${r.meanEffDist}m eff. (${r.meanDist}m dist, ${r.meanDrift}m drift)`
          : `${r.meanDist}m mean (${r.bestDist}m best)`;
    const flags = r.failures.length ? ` [${r.failures.join(",")}]` : "";
    lines.push(
      `- ${r.label}: ${main} → ${r.score}/100 | CG-area offset ${r.cgAreaOffsetMm}mm · Range/peak=${r.rangeToPeakRatio} · Flex ${r.maxTipMm}mm${flags}` +
        (advice ? ` | ${r.diagnostics.join(" ")}` : ""),
    );
  }

  return {
    ok: true,
    compositeScore,
    entry: compiled.entry,
    tracks: results,
    simVersion: SIM_VERSION,
    feedback: lines.join("\n"),
  };
}
