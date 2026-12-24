// Run the agentic task with opencode as the harness, sandboxed away from this repository.
// Usage: node bench/run-opencode.mjs --model opencode/<id> [--tracks all] [--max-tools 10] [--repeats 1]
//          [--base-url http://127.0.0.1:11434/v1] [--feedback raw] [--opencode <binary>] [--timeout-min 20] [--out runs/opencode]
// --base-url takes any keyless OpenAI-compatible server, such as Ollama or vLLM.
// Needs Linux with bubblewrap. The simulator stays outside the sandbox, behind bench/mcp-server.mjs.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { TRACKS, judgeSubmission } from "./judge.js";
import { SAMPLING, loadSystemPrompt } from "./runner.js";
import { textSubmission } from "./agent.js";
import { manifest } from "./experiments.mjs";
import { createSession, parseTracks, serveHttp } from "./mcp-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// Same wording as bench/agent.js.
export function prompts(tracks, maxTools) {
  const system = loadSystemPrompt() +
    `\n\n## Agentic Engineering Sandbox\nYou have up to ${maxTools} tool calls including submission. Calls after submission or the budget are ignored. If you omit submission, the best valid development design is used. Use \`inspect_geometry\` and \`simulate_plane\` to run controlled scientific ablations (sweep wing geometry, keel height/taper, camber, reflex, washout, winglets, elevons), then call \`submit_final\` with your best design!`;
  const summary = tracks.map((t) => `- ${TRACKS[t].label}: ${TRACKS[t].brief}`).join("\n");
  return { system, userText: `Design the highest-scoring A4 paper airplane for:\n${summary}\n\nUse your tools to iterate and optimize, then call submit_final.` };
}

export function opencodeConfig({ system, port, maxTools, model, baseUrl }) {
  const [provider, ...id] = model.split("/");
  return {
    $schema: "https://opencode.ai/config.json",
    // Declaring the model lets opencode use ones newer than its bundled list.
    provider: { [provider]: { models: { [id.join("/")]: {} },
      ...(baseUrl ? { npm: "@ai-sdk/openai-compatible", options: { baseURL: baseUrl, apiKey: "none" } } : {}) } },
    share: "disabled", autoupdate: false,
    mcp: { paperplane: { type: "remote", url: `http://127.0.0.1:${port}/mcp`, enabled: true, oauth: false, timeout: 300000 } },
    // Every built-in tool (shell, files, web, subagents) is denied. Only the plane tools remain.
    permission: { "*": "deny", "paperplane_*": "allow" },
    agent: { plane: { mode: "primary", prompt: system, temperature: SAMPLING.temperature, steps: maxTools + 2,
      permission: { "*": "deny", "paperplane_*": "allow" } } },
  };
}

// The sandbox holds system libraries, the opencode binary and an empty home. No repository, no host
// home directory and no host environment variables, so no credentials.
export function sandboxArgs({ binary, home, env = process.env }) {
  const args = ["--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--die-with-parent", "--new-session",
    "--uid", "65534", "--gid", "65534", "--clearenv", "--ro-bind", "/usr", "/usr", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--ro-bind", binary, "/opt/opencode", "--bind", home, "/work", "--chdir", "/work"];
  for (const link of ["bin", "lib", "lib64"]) if (fs.existsSync("/" + link)) args.push("--symlink", "usr/" + link, "/" + link);
  for (const file of ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl"]) args.push("--ro-bind-try", file, file);
  const set = { HOME: "/work", PATH: "/usr/bin:/bin", OPENCODE_CONFIG: "/work/opencode.json" };
  for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]) if (env[k]) set[k] = env[k];
  if (env.NODE_EXTRA_CA_CERTS) {
    args.push("--ro-bind", env.NODE_EXTRA_CA_CERTS, "/opt/ca.crt");
    set.NODE_EXTRA_CA_CERTS = "/opt/ca.crt";
  }
  for (const [k, val] of Object.entries(set)) args.push("--setenv", k, val);
  return args;
}

export const parseEvents = (stdout) => stdout.split("\n").flatMap((line) => {
  try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; }
});

export const quotaError = (log) => log.match(/Free usage limit reached|insufficient_quota|Insufficient balance/)?.[0] ?? null;

// Build the saved row in the same shape as bench/agent.js, so `npm run replay` can check it.
export function toRow({ session, events, model, tracks, maxTools, system, userText }) {
  const usage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, toolCalls: session.calls.length };
  const steps = events.filter((e) => e.type === "step_finish");
  for (const { part } of steps) {
    usage.inputTokens += part.tokens?.input ?? 0;
    usage.outputTokens += part.tokens?.output ?? 0;
    usage.reasoningTokens += part.tokens?.reasoning ?? 0;
    usage.cachedTokens += part.tokens?.cache?.read ?? 0;
  }
  const text = events.filter((e) => e.type === "text").at(-1)?.part.text ?? "";
  const rawText = session.submitted === undefined && textSubmission(text);
  const finalRaw = session.submitted ?? (rawText ? text : session.best);
  const sims = session.calls.filter((c) => c.name === "simulate_plane");
  const valid = sims.filter((c) => c.result.ok).length;
  const official = finalRaw != null ? judgeSubmission(finalRaw, { tracks, meta: { model } })
    : { ok: false, code: "NO_SUBMISSION", error: "Model did not produce a valid design", compositeScore: 0, tracks: {} };
  const failureTaxonomy = {};
  for (const { result } of sims) if (result.code) failureTaxonomy[result.code] = (failureTaxonomy[result.code] || 0) + 1;
  return {
    model, provider: "opencode", mode: `opencode-${maxTools}`, system, userText,
    trace: [{ text, tools: session.calls }], events, finalRaw,
    selection: session.submitted !== undefined ? "submitted" : rawText ? "raw-text" : "development",
    turns: steps.length, refusedCalls: session.refused,
    validRate: sims.length ? +((valid / sims.length) * 100).toFixed(1) : official.ok ? 100 : 0,
    usage, failureTaxonomy,
    history: sims.map(({ result }, i) => ({ turn: i + 1, ok: result.ok, code: result.code, compositeScore: result.score })),
    ...official,
  };
}

function runSandboxed({ binary, home, model, userText, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn("bwrap", [...sandboxArgs({ binary, home }), "/opt/opencode", "run", "--print-logs", "--format", "json", "--agent", "plane",
      "--model", model, "--title", "PaperPlaneBench", userText], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false, quota = null;
    child.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      stderr += d;
      // opencode retries an exhausted quota without reporting it, so stop as soon as the log shows one.
      quota ??= quotaError(stderr);
      if (quota) child.kill("SIGKILL");
    });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut, quota }); });
  });
}

export async function runSession({ binary, model, baseUrl, tracks, maxTools, advice, timeoutMs }) {
  const session = createSession({ tracks, maxTools, advice, model });
  const server = await serveHttp(session);
  const home = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "opencode-"));
  try {
    const { system, userText } = prompts(tracks, maxTools);
    fs.writeFileSync(path.join(home, "opencode.json"), JSON.stringify(opencodeConfig({ system, port: server.address().port, maxTools, model, baseUrl })));
    const out = await runSandboxed({ binary, home, model, userText, timeoutMs });
    const events = parseEvents(out.stdout);
    // A provider, solver or harness failure makes the session incomplete, unless a design was already submitted.
    const failed = events.find((e) => e.type === "error");
    const reason = session.error ? `Simulator: ${session.error.message}`
      : session.submitted !== undefined ? null
      : out.quota ? `Quota: ${out.quota}`
      : out.timedOut ? "Timed out"
      : failed ? `opencode: ${JSON.stringify(failed.error)}`
      : out.code !== 0 ? `opencode exited with ${out.code}: ${out.stderr.slice(-500)}`
      : !events.some((e) => e.type === "step_finish") ? `No model output: ${out.stderr.slice(-500)}` : null;
    if (reason) return { incomplete: reason, events, calls: session.calls };
    return { row: toRow({ session, events, model, tracks, maxTools, system, userText }) };
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function main() {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { model: string, "base-url": string, tracks: string, "max-tools": string, repeats: string,
    feedback: string, opencode: string, "timeout-min": string, out: string, group: string } });
  const tracks = parseTracks(v.tracks), maxTools = Number(v["max-tools"] ?? 10), repeats = Number(v.repeats ?? 1);
  const minutes = Number(v["timeout-min"] ?? 20), feedback = v.feedback ?? "advice";
  if (!v.model?.includes("/") || ![maxTools, repeats].every((n) => Number.isSafeInteger(n) && n > 0) || !(minutes > 0) ||
      !["advice", "raw"].includes(feedback)) throw Error("Specify --model provider/id and valid settings");
  const binary = fs.realpathSync(v.opencode ?? execFileSync("which", ["opencode"], { encoding: "utf8" }).trim());
  const version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim();
  const folder = path.resolve(v.out ?? path.join(root, "runs/opencode"));
  fs.mkdirSync(folder, { recursive: true });
  const metadata = manifest(), group = v.group ?? randomUUID();
  const hashes = Object.fromEntries(["mcp-server.mjs", "run-opencode.mjs"].map((f) =>
    [f, createHash("sha256").update(fs.readFileSync(path.join(here, f))).digest("hex")]));
  for (let replicate = 1; replicate <= repeats; replicate++) {
    const { row, incomplete, ...partial } = await runSession({ binary, model: v.model, baseUrl: v["base-url"], tracks, maxTools, advice: feedback === "advice", timeoutMs: minutes * 60000 });
    const config = { group, replicate, task: "generalist", tracks, requestedTracks: tracks, provider: "opencode", model: v.model,
      budget: { tools: maxTools }, condition: "opencode", example: true, feedback,
      endpointOrigin: v["base-url"] ? new URL(v["base-url"]).origin : undefined, harness: { name: "opencode", version, hashes },
      ...(incomplete ? { incomplete: true, reason: incomplete, partial } : {}) };
    const file = path.join(folder, randomUUID() + ".json");
    fs.writeFileSync(file, JSON.stringify({ ...metadata, created: new Date().toISOString(), config, entries: row ? [row] : [] }, null, 2), { flag: "wx", mode: 0o600 });
    console.log(row ? `${v.model} #${replicate}: ${row.compositeScore} ${row.code ?? ""} (${row.selection}, ${row.usage.toolCalls} tools, dev ${row.history.map((h) => h.compositeScore).join("/")})`
      : `${v.model} #${replicate}: INCOMPLETE ${incomplete}`, "\n  Saved", file);
    if (incomplete) process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
