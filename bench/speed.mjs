// Full search iterations per minute on a fixed set of planes: fold idea, validity check, build the
// plane, practice throws in the simulator. The planes depend only on --seed, so runs are comparable.
//   node bench/speed.mjs [--planes 200] [--workers N] [--track ceiling_cap] [--seed 1] [--rust]
// --rust flies with the Rust prototype in bench/rust (build it first).
import os from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { compileSubmission } from "./schema.js";
import { judgeSubmission, stockFor } from "./judge.js";
import { express, sampleGenome } from "./genetic.mjs";
import { rng } from "../sim/sheet.js";

async function flier(track, rust) {
  if (!rust) return (design) => judgeSubmission(design, { tracks: [track], quick: true }).compositeScore;
  const { evaluateRust } = await import("./rust/evaluate.mjs");
  const microns = stockFor([track]);
  return (design) => evaluateRust(compileSubmission(design, { microns }).entry, track).score;
}

if (!isMainThread && workerData?.speedTrack) {
  const fly = await flier(workerData.speedTrack, workerData.rust);
  parentPort.on("message", ([i, design]) => parentPort.postMessage([i, fly(design)]));
  parentPort.postMessage(null); // ready
} else if (isMainThread && process.argv[1] === fileURLToPath(import.meta.url)) {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { planes: string, workers: string, track: string, seed: string, rust: { type: "boolean" } } });
  const count = Number(v.planes ?? 200), workers = Number(v.workers ?? os.availableParallelism());
  const track = v.track ?? "ceiling_cap", random = rng(Number(v.seed ?? 1)), microns = stockFor([track]);
  const designs = [], scores = new Array(count);
  let invalid = 0;
  const started = performance.now();
  while (designs.length < count) {
    const design = express(sampleGenome(random));
    if (compileSubmission(design, { microns }).ok) designs.push(design);
    else invalid++;
  }
  const proposed = performance.now();
  await new Promise((resolve, reject) => {
    let next = 0, left = count;
    const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url), { workerData: { speedTrack: track, rust: v.rust } }));
    const send = (w) => next < count && w.postMessage([next, designs[next++]]);
    for (const w of pool) {
      w.on("error", reject);
      w.on("message", (message) => {
        if (!message) return send(w);
        const [i, score] = message;
        scores[i] = score;
        if (--left) send(w);
        else Promise.all(pool.map((x) => x.terminate())).then(resolve);
      });
    }
  });
  const seconds = (performance.now() - started) / 1000;
  const sum = scores.reduce((a, b) => a + b, 0);
  console.log(`${count} planes (${invalid} invalid ideas skipped), ${track}, ${workers} workers${v.rust ? ", Rust flight loop" : ""}`);
  console.log(`fold ideas and validity check ${((proposed - started) / 1000).toFixed(1)}s, total ${seconds.toFixed(1)}s`);
  console.log(`${Math.round((60 * count) / seconds)} iterations per minute, score sum ${sum.toFixed(1)}`);
}
