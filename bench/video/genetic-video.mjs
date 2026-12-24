// Video of a genetic search result on the ceiling_cap track: the record-setting ancestors of the winner in flight.
// Usage: node bench/video/genetic-video.mjs <result.json> <out.mp4> [--bar "Name=score"]... [--stills 5,20]
// Needs ffmpeg and Playwright. Set CHROMIUM_PATH to use a Chromium that Playwright did not install.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { compileSubmission } from "../schema.js";
import { judgeSubmission, launchGrid, TRACKS } from "../judge.js";
import { bestKnown } from "../harbor/build-tasks.mjs";
import { paper } from "../../sim/paper.js";
import { fly } from "../../sim/panelFlight.js";
import { blank, fold } from "../../sim/sheet.js";

const { values, positionals: [input, output] } = parseArgs({ allowPositionals: true, options: { bar: { type: "string", multiple: true }, stills: { type: "string" } } });
const result = JSON.parse(fs.readFileSync(input, "utf8")), id = "ceiling_cap", track = TRACKS[id];
if (result.config.tracks.join() !== id) throw Error("This video only supports the ceiling_cap track");
const launch = launchGrid(track, true)[1];

const pack = (sheet) => sheet.map((f) => f.map(([x, y, z]) => [-y, x, -z].map((v) => +v.toFixed(5))));
function flight(design, folds) {
  const { entry } = compileSubmission(design), sheet = paper(entry, { ...track.options });
  const states = fly(sheet.b, { ceilingM: track.ceilingM, ...track.flight, ...launch, sheet, dt: 0.001 });
  const out = { path: states.filter((_, i) => i % 10 === 0 || i === states.length - 1).map((s) => [s.t, ...s.pos, ...s.q].map((x) => +x.toFixed(4))), seq: [] };
  let flat = blank(design.landscape);
  for (const a of entry.actions) {
    if (folds) out.seq.push({ st: Array.from({ length: 13 }, (_, k) => pack(k ? fold(flat, a, k / 12) : flat)) });
    flat = fold(flat, a, 1);
  }
  return { ...out, mesh: pack(flat) };
}

const LABELS = { nose_corner: "front corners", nose_tuck: "nose tuck", wing_sweep: "swept edges", crease: "angled crease" };
const names = (d) => d.folds.filter((f) => LABELS[f.type]).map((f) => LABELS[f.type]);
// Fold changes first, then the largest numeric changes of the parts both planes have.
function changes(a, b) {
  const before = names(a), after = names(b), out = [];
  for (const n of new Set([...before, ...after])) {
    const d = after.filter((x) => x === n).length - before.filter((x) => x === n).length;
    if (d) out.push(`${d > 0 ? "Added" : "Removed"} fold: ${n}`);
  }
  const values = (d) => {
    const keel = d.folds.find((f) => f.type === "keel"), tip = d.folds.find((f) => f.type === "winglet");
    const v = { "Keel height": [keel.height_mm, " mm", 33], "Wing angle": [keel.dihedral_deg, "°", 40], "Trailing edge up": [d.shaping.reflex, "°", 8], "Wing twist": [d.shaping.washout_deg, "°", 16], "Wing curve": [d.shaping.camber, "", 8] };
    if (tip) v["Wingtip bend"] = [tip.angle_deg, "°", 180];
    if (before.join() === after.join()) d.folds.forEach((f, i) => {
      if (f.type === "nose_corner") v[`Front corner depth${i > 1 ? " (2nd)" : ""}`] = [f.depth_mm, " mm", 120];
      if (f.type === "nose_tuck") v["Nose tuck"] = [f.fraction * 100, "%", 45];
    });
    return v;
  };
  const x = values(a), y = values(b);
  const moved = Object.keys(x).filter((k) => y[k] && Math.abs(x[k][0] - y[k][0]) / x[k][2] > 0.01).sort((p, q) => Math.abs(x[q][0] - y[q][0]) / x[q][2] - Math.abs(x[p][0] - y[p][0]) / x[p][2]);
  return [...out, ...moved.map((k) => `${k}: ${+x[k][0].toFixed(1)} → ${+y[k][0].toFixed(1)}${y[k][1]}`)].slice(0, 5);
}
const steps = (design) => design.folds.flatMap((f) => ({
  nose_tuck: [`Fold the nose back ${Math.round(f.fraction * 100)}%`], nose_corner: ["Fold in one front corner", "Fold in the other front corner"],
  wing_sweep: ["Fold in one front edge", "Fold in the other front edge"], crease: ["Fold one angled crease", "Fold the matching crease"],
  keel: [`Pinch a ${Math.round(f.height_mm)} mm keel`], winglet: ["Bend one wingtip", "Bend the other wingtip"] })[f.type]);

// Follow the better parent back from the winner, and show each plane that beat everything before it on that line.
const byId = new Map(result.ancestry.map((a) => [a.id, a])), line = [];
for (let p = result.ancestry.at(-1); p; p = p.parents.map((i) => byId.get(i)).sort((a, b) => b.score - a.score)[0]) line.unshift(p);
const shown = line.filter((p, i) => line.slice(0, i).every((q) => q.score < p.score));
const flights = shown.map((p, i) => ({ ...flight(p.design, i === shown.length - 1), generation: p.generation, score: p.score, steps: steps(p.design),
  head: i === 0 ? "A random start" : i === shown.length - 1 ? "The winner" : "A better child", changes: i ? changes(shown[i - 1].design, p.design) : [] }));
const known = bestKnown(id), final = judgeSubmission(result.design, { tracks: [id] });
const bars = [["Evolved plane", final.compositeScore], ["Best published design", known.score], ...(values.bar ?? []).map((b) => [b.split("=")[0], Number(b.split("=")[1])])];
const throws = final.tracks[id].trials?.length ?? 24;
const data = { flights, champ: flight(known.design), bars, generations: result.config.generations, hits: `${final.tracks[id].ceilingHits} of ${throws}`,
  points: result.history.flatMap((h) => h.scores.map((s) => ({ t: h.generation, s }))),
  sub: [`${result.evaluations} planes over ${result.config.generations} generations. The best ones breed, with random changes.`, "Goal: fly as far as possible under a 2.8 m ceiling"] };

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }), page = `file://${path.join(path.dirname(fileURLToPath(import.meta.url)), "page.html")}`;
const open = async () => {
  const p = await browser.newPage();
  p.on("pageerror", (e) => { throw e; });
  await p.goto(page);
  return { p, duration: await p.evaluate((d) => init(d), data) };
};
const pages = await Promise.all(Array.from({ length: values.stills ? 1 : 3 }, open)), { duration } = pages[0];
const frame = async ({ p }, t) => Buffer.from((await p.evaluate((t) => frame(t), t)).split(",")[1], "base64");
if (values.stills) {
  for (const [i, t] of values.stills.split(",").entries()) fs.writeFileSync(`${output}-${i}.jpg`, await frame(pages[0], +t < 0 ? duration + +t : +t));
} else {
  const ffmpeg = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", "30", "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", output], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((resolve, reject) => ffmpeg.on("close", (code) => (code ? reject(Error(`ffmpeg exited ${code}`)) : resolve())));
  const total = Math.floor(duration * 30);
  for (let i = 0; i < total; i += pages.length)
    for (const image of await Promise.all(pages.slice(0, total - i).map((p, k) => frame(p, (i + k) / 30))))
      if (!ffmpeg.stdin.write(image)) await new Promise((r) => ffmpeg.stdin.once("drain", r));
  ffmpeg.stdin.end();
  await done;
}
await browser.close();
console.log(`${duration.toFixed(1)} s, ${shown.map((p) => `gen ${p.generation}: ${p.score}`).join(", ")}, final ${final.compositeScore}, ceiling ${data.hits}`);
