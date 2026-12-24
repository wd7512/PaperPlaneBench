// The score part of evaluateTrack in bench/judge.js, flown by the Rust loop. It returns the score
// only, without the diagnostics and failure flags the judge reports.
import { FINAL_SEEDS, TRACKS, launchGrid, normalizeScore } from "../judge.js";
import { paper } from "../../sim/paper.js";
import { flyRust } from "./flight.mjs";

export function evaluateRust(entry, trackId, { quick = true } = {}) {
  const track = TRACKS[trackId];
  if (!quick) throw Error("Final scoring stays with the JavaScript judge");
  const options = { ...track.options, payload: track.payload };
  let total = 0;
  const launches = launchGrid(track, quick);
  for (const th of launches) {
    const sheet = paper(entry, options);
    const r = flyRust(sheet, { ceilingM: track.ceilingM, ...track.flight, speed: th.speed, angle: th.angle, wind: th.wind, dt: 0.001 });
    const dist = Math.max(0, r.x), drift = Math.abs(r.y);
    total += track.metric === "dur" ? r.t : track.driftPenalty ? Math.max(0, dist - track.driftPenalty * drift) : dist;
  }
  return { score: +normalizeScore(total / launches.length, track.dartRef, track.champRef).toFixed(1) };
}
