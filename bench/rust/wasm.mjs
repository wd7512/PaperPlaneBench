// The compiled module and the one input buffer it shares with JavaScript.
// Build first: see bench/rust/README.md
import fs from "node:fs";

const file = new URL("./target/wasm32-unknown-unknown/release/ppb_flight.wasm", import.meta.url);
const { exports } = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file)));

// Copies the numbers in, runs the named export and returns a reader for its result.
export function call(name, head, body = []) {
  const at = exports.input(head.length + body.length) >>> 0;
  const buffer = new Float64Array(exports.memory.buffer, at, head.length + body.length);
  buffer.set(head);
  buffer.set(body, head.length);
  const ptr = exports[name]() >>> 0;
  return (offset, length) => new Float64Array(exports.memory.buffer, ptr + 8 * offset, length);
}
