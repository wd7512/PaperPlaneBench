// The compiled module and the one input buffer it shares with JavaScript. `call` is null, and
// JavaScript is used, if the module is not built (npm run build:rust), if the JavaScript it was
// ported from has changed since, or if PPB_ENGINE=js.
import fs from "node:fs";
import { createHash } from "node:crypto";
import ported from "./ported.json" with { type: "json" };

export function changedSources() {
  return Object.entries(ported).filter(([file, hash]) =>
    createHash("sha256").update(fs.readFileSync(new URL(`../../${file}`, import.meta.url))).digest("hex") !== hash,
  ).map(([file]) => file);
}

function load() {
  if (process.env.PPB_ENGINE === "js") return null;
  let bytes;
  try {
    bytes = fs.readFileSync(new URL("./target/wasm32-unknown-unknown/release/ppb_flight.wasm", import.meta.url));
  } catch (error) {
    if (error.code === "ENOENT") return null; // not built
    throw error;
  }
  const changed = changedSources();
  if (changed.length) {
    console.warn(`Using JavaScript: ${changed.join(", ")} changed since the Rust port. See bench/rust/README.md.`);
    return null;
  }
  return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
}

const exports = load();

// Copies the numbers in, runs the named export and returns a reader for its result.
export const call = exports && ((name, head, body = []) => {
  const at = exports.input(head.length + body.length) >>> 0;
  const buffer = new Float64Array(exports.memory.buffer, at, head.length + body.length);
  buffer.set(head);
  buffer.set(body, head.length);
  const ptr = exports[name]() >>> 0;
  return (offset, length) => new Float64Array(exports.memory.buffer, ptr + 8 * offset, length);
});
