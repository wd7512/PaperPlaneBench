import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { TRACKS } from "./bench/judge.js";
import { compileSubmission } from "./bench/schema.js";
import { paper } from "./sim/paper.js";
import { fly } from "./sim/panelFlight.js";

const built = fs.existsSync(new URL("./bench/rust/target/wasm32-unknown-unknown/release/ppb_flight.wasm", import.meta.url));

test("the Rust flight loop flies the same paths as JavaScript", { skip: !built && "bench/rust is not built" }, async () => {
  const { flyRust } = await import("./bench/rust/flight.mjs");
  const winner = JSON.parse(fs.readFileSync(new URL("./bench/submissions/genetic-ceiling-cap.json", import.meta.url)));
  const { entry } = compileSubmission(winner);
  for (const id of ["cruiser", "ceiling_cap", "tail_payload"]) {
    const track = TRACKS[id], options = { ...track.options, payload: track.payload };
    const settings = { ceilingM: track.ceilingM, ...track.flight, ...track.throws[0], dt: 0.001 };
    const a = paper(entry, options), b = paper(entry, options);
    const js = fly(a.b, { sheet: a, ...settings }), rust = flyRust(b, settings, true);
    assert.equal(rust.points, js.length, id);
    js.forEach((p, i) => p.pos.forEach((x, k) => assert.ok(Math.abs(x - rust.path[3 * i + k]) < 1e-9, `${id} step ${i}`)));
    assert.equal(rust.hitCeiling, js.some((p) => p.ceilingHit), id);
  }
});
