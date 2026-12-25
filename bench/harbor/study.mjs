// Run the timed tasks against a model through harbor-research-runner (hrr), then write score against designs flown.
// Usage: node bench/harbor/study.mjs --hrr <harbor-research-runner checkout> [--tracks all] [--repeats 3] [--minutes 15]
//          [--model openrouter/...:free] [--out runs/hrr] [--resume <run id>] [--check-only] [--starters pack.json|none]
// Needs Linux with Docker, and hrr installed in its checkout (uv sync). HRR_DIR can stand in for --hrr.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { parseTracks } from "../mcp-server.mjs";
import { summarize } from "./curve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL = "openrouter/nvidia/nemotron-3.5-super-vl:free";
const OPENCODE = "e78283a2217c8c7501c5b45a4687ab1781f8e8c2"; // opencode 2.6.7

// JSON is valid YAML, so the job file needs no YAML library.
export const jobFile = ({ name, model, repeats, tasks, slugs, machineCheck, containerHost, commit = OPENCODE }) => ({
  name, model, repetitions: repeats, concurrency: 1, task_order: "as_listed",
  tasks: { path: tasks, include: slugs, exclude: [], images: "build", host_ports: "unknown" },
  machine_check: machineCheck,
  arms: [{ label: "opencode", harness: "opencode", commit }],
  proxy: { host: "0.0.0.0", port: 8766, container_host: containerHost },
  limits: { memory_reserve_mb: 2048 },
});

// The card sits beside the job file, where hrr looks for cards it does not ship. Its new id keeps the
// shipped card for the same model from taking precedence.
export function relayCard(card, port) {
  const [first] = card.endpoints;
  return { upstream: first, card: { ...card, id: `relayed/${card.id}`, endpoints: [`http://127.0.0.1:${port}${new URL(first).pathname}`] } };
}

// For a free OpenRouter model that hrr ships no card for.
export const freeCard = (id) => ({
  id, upstream_model: id.slice("openrouter/".length), api: "chat",
  endpoints: ["https://openrouter.ai/api/v1/chat/completions"], key_env: ["OPENROUTER_API_KEY"],
  tokens_per_minute: null, pricing: { input: 0, output: 0, cached_read: 0 }, variants: {}, withdrawn: false, reason: null,
});

const cardPath = (root, id) => path.join(root, `${id.replaceAll(":", "__colon__")}.json`);
const RELAY_PORT = 8767;

function startRelay(upstream) {
  return spawn(process.execPath, [path.join(here, "relay.mjs"), upstream, String(RELAY_PORT)],
    { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
}

// A key kept for free models only is lent to free models only.
export function modelEnv(model, env = process.env) {
  if (env.OPENROUTER_API_KEY || !model.endsWith(":free") || !env.openrouter_free_only_key) return env;
  return { ...env, OPENROUTER_API_KEY: env.openrouter_free_only_key };
}

async function main() {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { hrr: string, tracks: string, repeats: string, minutes: string, model: string, out: string,
    resume: string, starters: string, "check-only": { type: "boolean" } } });
  const hrrDir = v.hrr ?? process.env.HRR_DIR;
  const tracks = parseTracks(v.tracks), repeats = Number(v.repeats ?? 3), minutes = Number(v.minutes ?? 15), model = v.model ?? MODEL;
  if (!hrrDir) throw Error("Give the harbor-research-runner checkout with --hrr or HRR_DIR");
  if (!Number.isSafeInteger(repeats) || repeats < 1 || !(minutes > 0)) throw Error("Invalid repeats or time limit");
  const hrr = path.resolve(hrrDir, ".venv/bin/hrr");
  if (!fs.existsSync(hrr)) throw Error(`${hrr} not found. Run "uv sync" in the harbor-research-runner checkout.`);

  const out = path.resolve(v.out ?? path.join(here, "../../runs/hrr"));
  const dirs = { runs: path.join(out, "runs"), evidence: path.join(out, "evidence") };
  const manifest = path.join(out, "harness-manifest.toml");
  fs.mkdirSync(dirs.runs, { recursive: true });
  const env = modelEnv(model);
  // Asynchronous, so that nothing blocks while the relay runs beside hrr.
  const call = (args) => new Promise((resolve, reject) =>
    spawn(hrr, args, { stdio: "inherit", env, cwd: out }).on("error", reject).on("close", resolve));
  const must = async (args) => { const status = await call(args); if (status !== 0) throw Error(`hrr ${args[0]} exited with ${status}`); };

  // Behind an HTTPS proxy, hrr's requests go through the relay (see relay.mjs).
  let jobModel = model, upstream;
  const writeCard = (card) => {
    fs.mkdirSync(path.dirname(cardPath(out, card.id)), { recursive: true });
    fs.writeFileSync(cardPath(out, card.id), JSON.stringify(card, null, 2) + "\n");
  };
  const shippedPath = cardPath(path.resolve(hrrDir, "src/harbor_research_runner/job_config/model_cards"), model);
  const shipped = fs.existsSync(shippedPath) ? JSON.parse(fs.readFileSync(shippedPath, "utf8")) : null;
  if (!shipped && !(model.startsWith("openrouter/") && model.endsWith(":free"))) throw Error(`hrr has no model card for ${model}`);
  if (env.HTTPS_PROXY) {
    const relayed = relayCard(shipped ?? freeCard(model), RELAY_PORT);
    jobModel = relayed.card.id;
    upstream = relayed.upstream;
    writeCard(relayed.card);
  } else if (!shipped) writeCard(freeCard(model));
  const withRelay = async (args) => {
    const child = upstream && startRelay(upstream);
    try { return await call(args); } finally { child?.kill(); }
  };

  let runId = v.resume, status;
  if (runId) status = await withRelay(["run", "--resume", runId, "--runs-dir", dirs.runs, "--evidence-dir", dirs.evidence, "--manifest", manifest]);
  else {
    const containerHost = execFileSync("docker", ["network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}"], { encoding: "utf8" }).trim();
    const tasks = path.join(out, "tasks");
    execFileSync(process.execPath, [path.join(here, "build-tasks.mjs"), "--tracks", tracks.join(","), "--minutes", String(minutes),
      "--out", tasks, "--allow-host", containerHost,
      ...(v.starters ? ["--starters", v.starters === "none" ? v.starters : path.resolve(v.starters)] : [])], { stdio: "inherit" });
    const name = "paperplane";
    const job = path.join(out, "job.yaml"), machineCheck = path.join(out, "machine-check.json");
    fs.writeFileSync(job, JSON.stringify(jobFile({ name, model: jobModel, repeats, tasks, slugs: tracks.map((t) => t.replaceAll("_", "-")),
      machineCheck, containerHost }), null, 2) + "\n");
    // Each task's reference solution must pass on this machine. No model calls.
    await must(["check-machine", "--job", job, "--out", machineCheck, "--runs-dir", dirs.runs]);
    if (v["check-only"]) return;
    if (!fs.existsSync(manifest) || !fs.readFileSync(manifest, "utf8").includes(OPENCODE))
      await must(["build-harness", "--harness", "opencode", "--commit", OPENCODE, "--manifest", manifest]);
    const before = new Set(fs.readdirSync(dirs.runs));
    status = await withRelay(["run", job, "--runs-dir", dirs.runs, "--evidence-dir", dirs.evidence, "--manifest", manifest]);
    runId = fs.readdirSync(dirs.runs).filter((f) => f.startsWith(name + "-") && !before.has(f)).sort().at(-1);
  }
  // 0 is complete, 3 finished with gaps, 2 halted (quota, for example) and can be resumed.
  if (runId && fs.existsSync(path.join(dirs.runs, runId, "harbor-job"))) {
    const folder = path.join(out, "results", runId);
    summarize({ run: path.join(dirs.runs, runId), out: folder });
    console.log(`Scores against designs flown: ${folder}`);
  }
  if (status === 2) console.log(`Halted. Continue with: node bench/harbor/study.mjs --hrr ${hrrDir} --model ${model} --resume ${runId}`);
  process.exitCode = status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
