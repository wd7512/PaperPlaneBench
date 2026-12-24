#!/usr/bin/env node
// Command line for the practice simulator service: plane check|fly <design.json>
import fs from "node:fs";

const [command, file = "/app/plane.json"] = process.argv.slice(2);
const name = { check: "inspect_geometry", fly: "simulate_plane" }[command];
if (!name) {
  console.error("Usage: plane check|fly [design.json]\n  check  validate the folds and print the geometry\n  fly    run practice flights and print the score and feedback\nThe default file is /app/plane.json.");
  process.exit(2);
}
let design;
try {
  design = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (error) {
  console.error(`Cannot read ${file}: ${error.message}`);
  process.exit(1);
}
const res = await fetch(process.env.PLANE_SIMULATOR ?? "http://simulator:8123/mcp", {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { design } } }),
});
const { result, error } = await res.json();
if (error) {
  console.error(error.message);
  process.exit(1);
}
const out = JSON.parse(result.content[0].text);
console.log(out.feedback ?? JSON.stringify(out, null, 2));
if (!out.ok) process.exitCode = 1;
