// Generate one timed Harbor task per track. No model calls.
// Usage: node bench/harbor/build-tasks.mjs [--tracks all] [--minutes 15] [--out dist/harbor] [--allow-host <host or IP>]...
// The instructions give the starter pack that every method gets. --starters pack.json|none changes it.
// The agent phase has no internet. --allow-host opens single hosts, such as a model proxy.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { TRACKS, judgeSubmission } from "../judge.js";
import { loadSystemPrompt } from "../runner.js";
import { parseTracks } from "../mcp-server.mjs";
import { loadStarters, starterPack } from "../env/starters.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const NODE = "node:24.8.0-bookworm"; // matches .nvmrc; includes Python, git and curl for the agent

const bundle = async (entry) => (await build({ entryPoints: [path.join(here, entry)], bundle: true, platform: "node", format: "esm", write: false })).outputFiles[0].text;

// The strongest published design that the judge accepts as a submission.
export function bestKnown(track) {
  const { entries } = JSON.parse(fs.readFileSync(path.join(here, "../showcase.json"), "utf8"));
  const ranked = entries.filter((e) => e.entry?.actions && e.tracks?.[track]).sort((a, b) => b.tracks[track].score - a.tracks[track].score);
  for (const { entry } of ranked) {
    const { name, landscape, shaping, actions } = entry;
    const design = { name, landscape, shaping, actions };
    const result = judgeSubmission(design, { tracks: [track] });
    if (result.ok && result.compositeScore > 0) return { design, score: result.compositeScore };
  }
  throw Error(`No valid known design for ${track}`);
}

export const taskToml = ({ slug, track, minutes, allowHosts = [] }) => `schema_version = "1.4"
artifacts = ["/app/plane.json", { source = "/logs/practice.jsonl", service = "simulator" }]

[task]
name = "paperplanebench/${slug}"
version = "1.0.0"
description = "Design a folded A4 paper plane in ${minutes} minutes: ${TRACKS[track].label}"

[metadata]
category = "engineering-design"
track = "${track}"

[agent]
timeout_sec = ${minutes * 60}.0
${allowHosts.length ? `network_mode = "allowlist"\nallowed_hosts = ${JSON.stringify(allowHosts)}` : 'network_mode = "no-network"'}

[verifier]
timeout_sec = 300.0
environment_mode = "separate"

[verifier.environment]
network_mode = "no-network"
memory_mb = 1024

[environment]
build_timeout_sec = 600.0
memory_mb = 2048

[environment.healthcheck]
command = "node -e \\"fetch('http://127.0.0.1:8123/mcp').then(r => process.exit(r.status === 405 ? 0 : 1), () => process.exit(1))\\""
interval_sec = 1.0
timeout_sec = 5.0
retries = 30

[[environment.mcp_servers]]
name = "paperplane"
transport = "streamable-http"
url = "http://127.0.0.1:8123/mcp"
`;

// The starter pack and its practice scores on this track, as the search methods get them.
function starterSection(track, starters) {
  if (!starters.length) return "";
  const planes = starterPack(starters).map(({ design }) => {
    const { ok, code, compositeScore } = judgeSubmission(design, { tracks: [track], quick: true });
    if (!ok) throw Error(`Starter ${design.name} is not valid for ${track}: ${code}`);
    return `${design.name}, practice score ${compositeScore}:\n\n\`\`\`json\n${JSON.stringify(design)}\n\`\`\``;
  });
  return `## Starter pack

Every designer of this plane, search method or model, starts with the same planes and scores. You may use them or ignore them.

${planes.join("\n\n")}

`;
}

export function instruction({ track, minutes, starters = loadStarters() }) {
  // The task takes a file, not a chat reply, so the benchmark's name and title are left out.
  const rules = loadSystemPrompt().replace(/^# .*\n+/, "");
  const { brief, label } = TRACKS[track];
  return `Design a paper plane and save it as JSON to /app/plane.json.

Goal: ${label}. ${brief}

You have ${minutes} minutes of wall-clock time. When it runs out, whatever is in /app/plane.json is scored, so save a valid design early and only replace it with a better one.

A practice simulator is available as a command, with no limit on use other than time:

- \`plane check [file]\` validates the folds and prints the geometry.
- \`plane fly [file]\` runs practice flights and prints a score out of 100 with feedback.

The final score uses the same simulator with launch conditions that differ from practice, plus copies of your plane with small folding errors. Your score is compared with the best known design. You may write your own scripts, for example to search over designs. There is no internet access.

${starterSection(track, starters)}${rules}`;
}

export async function buildTask({ track, minutes, out, bundles, allowHosts, starters }) {
  const slug = track.replaceAll("_", "-");
  const dir = path.join(out, slug), { design, score } = bestKnown(track);
  fs.rmSync(dir, { recursive: true, force: true });
  const write = (file, text, mode) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text, { mode });
  };
  write("task.toml", taskToml({ slug, track, minutes, allowHosts }));
  write("instruction.md", instruction({ track, minutes, starters }));
  // The agent's image holds only the client. The simulator runs in its own container.
  write("environment/Dockerfile", `FROM ${NODE}\nCOPY plane.mjs /usr/local/bin/plane\nRUN chmod 755 /usr/local/bin/plane\nWORKDIR /app\n`);
  write("environment/plane.mjs", fs.readFileSync(path.join(here, "plane.mjs"), "utf8"));
  write("environment/docker-compose.yaml", `services:
  # Sharing the agent's network keeps the simulator on 127.0.0.1 when the internet is cut off.
  simulator:
    build:
      context: ./simulator
    init: true
    network_mode: service:main
`);
  write("environment/simulator/Dockerfile", `FROM ${NODE}\nCOPY server.mjs /srv/server.mjs\nRUN mkdir -p /logs\nCMD ["node", "/srv/server.mjs", "--practice", "--tracks", "${track}", "--port", "8123", "--log", "/logs/practice.jsonl"]\n`);
  write("environment/simulator/server.mjs", bundles.server);
  write("tests/Dockerfile", `FROM ${NODE}\nCOPY . /tests/\nRUN chmod 755 /tests/test.sh && mkdir -p /app\nWORKDIR /app\n`);
  write("tests/test.sh", "#!/bin/sh\nset -eu\nexec node /tests/judge.mjs\n", 0o755);
  write("tests/judge.mjs", bundles.judge);
  write("tests/config.json", JSON.stringify({ track, target: score }) + "\n");
  write("solution/plane.json", JSON.stringify(design, null, 2) + "\n");
  write("solution/solve.sh", "#!/bin/sh\nset -eu\ncp /solution/plane.json /app/plane.json\nplane fly\n", 0o755);
  return { slug, target: score, solution: design.name };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { tracks: string, minutes: string, out: string, starters: string, "allow-host": { type: "string", multiple: true } } });
  const minutes = Number(v.minutes ?? 15), out = path.resolve(v.out ?? path.join(here, "../../dist/harbor"));
  if (!(minutes > 0)) throw Error("Invalid time limit");
  const bundles = { server: await bundle("../mcp-server.mjs"), judge: await bundle("judge.mjs") };
  for (const track of parseTracks(v.tracks)) console.log(await buildTask({ track, minutes, out, bundles, allowHosts: v["allow-host"], starters: loadStarters(v.starters) }));
  console.log(`Tasks written to ${out}`);
}
