import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { changedSources } from "./bench/rust/wasm.mjs";

const built = fs.existsSync(new URL("./bench/rust/target/wasm32-unknown-unknown/release/ppb_flight.wasm", import.meta.url));
const skip = !built && "bench/rust is not built";
const node = (args, env = {}) =>
  execFileSync(process.execPath, args, { cwd: new URL(".", import.meta.url), encoding: "utf8", env: { ...process.env, PPB_ENGINE: "", ...env } });

test("the Rust lattice and flight loop match JavaScript", { skip }, () => {
  node(["bench/rust/compare.mjs", "--planes", "7"]); // exits with an error if they differ
});

test("the JavaScript the engine was ported from is unchanged", () => {
  assert.deepEqual(changedSources(), [], "port the change to bench/rust, then update bench/rust/ported.json");
});

test("the judge gives the same results with either engine", { skip }, () => {
  const script = `
    import fs from "node:fs";
    import { judgeSubmission, ALL_TRACKS } from "./bench/judge.js";
    const design = fs.readFileSync("bench/submissions/genetic-ceiling-cap.json", "utf8");
    console.log(JSON.stringify(judgeSubmission(design, { tracks: ["cruiser", "ceiling_cap"], keepSamplePath: true })));`;
  const run = (env) => JSON.parse(node(["--input-type=module", "-e", script], env));
  // Raw flight numbers differ by round-off, around 1e-13. Everything reported is rounded or equal.
  const same = (a, b, path) => {
    if (typeof a === "number") return assert.ok(Math.abs(a - b) < 1e-9, `${path}: ${a} != ${b}`);
    if (a === null || typeof a !== "object") return assert.equal(a, b, path);
    assert.deepEqual(Object.keys(b), Object.keys(a), path);
    for (const k of Object.keys(a)) same(a[k], b[k], `${path}.${k}`);
  };
  same(run({ PPB_ENGINE: "js" }), run(), "result");
});
