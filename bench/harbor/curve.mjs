// Score against designs flown for one hrr run: curve.csv (one row per practice flight) and summary.csv (one row per trial).
// Usage: node bench/harbor/curve.mjs <run folder> <out folder>
// Practice scores come from the trial's log. The best practice design so far is also scored on the final
// launches, so curves can be compared with methods that report final scores.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeSubmission } from "../judge.js";

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
// A trial stopped by force can leave a half-written last line.
const readLines = (file) => fs.existsSync(file)
  ? fs.readFileSync(file, "utf8").split("\n").flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } })
  : [];

export function curve(calls, track) {
  const scored = new Map(); // a design is scored on the final launches once
  let flights = 0, best = null, design = null;
  return calls.filter((c) => c.name === "simulate_plane").map(({ seconds, args, result }) => {
    flights++;
    if (result.ok && (best === null || result.score > best)) {
      best = result.score;
      design = JSON.stringify(args?.design || args);
    }
    if (design !== null && !scored.has(design)) scored.set(design, judgeSubmission(design, { tracks: [track] }).compositeScore);
    return { flights, seconds, practice: result.ok ? result.score : 0, bestPractice: best ?? 0, finalOfBest: design === null ? 0 : scored.get(design) };
  });
}

export function readTrials(run) {
  const jobs = path.join(run, "harbor-job");
  return fs.readdirSync(jobs, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().flatMap((trial) => {
    const result = readJson(path.join(jobs, trial, "result.json"));
    if (!result) return []; // still running, or the run stopped before Harbor wrote it
    const track = result.task_name.split("/").at(-1).replaceAll("-", "_");
    const reward = readJson(path.join(jobs, trial, "verifier/reward.json"));
    return [{ trial, track, reward, calls: readLines(path.join(jobs, trial, "artifacts/logs/practice.jsonl")) }];
  });
}

const csv = (header, rows) => [header, ...rows].map((r) => r.join(",")).join("\n") + "\n";

export function summarize({ run, out }) {
  const points = [], summary = [];
  for (const { trial, track, reward, calls } of readTrials(run)) {
    const rows = curve(calls, track);
    for (const r of rows) points.push([track, trial, r.flights, r.seconds, r.practice, r.bestPractice, r.finalOfBest]);
    // An unjudged trial is left blank rather than counted as zero.
    summary.push([track, trial, rows.length, reward?.score ?? "", reward?.reward ?? "", reward?.valid ?? ""]);
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "curve.csv"), csv(["track", "trial", "flights", "seconds", "practice", "best_practice", "final_of_best_practice"], points));
  fs.writeFileSync(path.join(out, "summary.csv"), csv(["track", "trial", "flights", "final_score", "reward", "valid"], summary));
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [run, out] = process.argv.slice(2);
  if (!run || !out) throw Error("Usage: node bench/harbor/curve.mjs <run folder> <out folder>");
  summarize({ run: path.resolve(run), out: path.resolve(out) });
}
