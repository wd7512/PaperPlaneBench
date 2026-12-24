import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { TOOLS, createSession, handleMessage, serveHttp } from "./bench/mcp-server.mjs";
import { opencodeConfig, parseEvents, quotaError, runSession, sandboxArgs, toRow } from "./bench/run-opencode.mjs";
import { manifest } from "./bench/experiments.mjs";
import { instruction, taskToml } from "./bench/harbor/build-tasks.mjs";
import { verify } from "./bench/replay.mjs";
import sample from "./bench/submissions/sample-swept-needle.json" with { type: "json" };

const tracks = ["ceiling_cap"];
const events = parseEvents([
  "not json",
  JSON.stringify({ type: "step_finish", part: { tokens: { input: 5, output: 3, reasoning: 2, cache: { read: 7 } } } }),
  JSON.stringify({ type: "text", part: { text: "done" } }),
].join("\n"));
const check = (session, extra = {}) => {
  const row = toRow({ session, events, model: "fixture", tracks, maxTools: 3, system: "", userText: "", ...extra });
  const run = JSON.parse(JSON.stringify({ ...manifest(), config: { tracks, budget: { tools: 3 }, feedback: "advice" }, entries: [row] }));
  verify(run);
  return row;
};

test("the MCP server enforces the budget and ends at submission", () => {
  const session = createSession({ tracks, maxTools: 2 });
  assert.equal(session.call("inspect_geometry", { design: sample }).toolCallsLeft, 1);
  assert.equal(session.call("simulate_plane", { design: { folds: [] } }).ok, false);
  assert.match(session.call("simulate_plane", { design: sample }).error, /over/);
  assert.equal(session.calls.length, 2);
  assert.equal(session.refused, 1);

  const early = createSession({ tracks, maxTools: 5 });
  assert.deepEqual(early.call("submit_final", { design: sample }), { ok: true, status: "submitted", toolCallsLeft: 0 });
  assert.match(early.call("simulate_plane", { design: sample }).error, /over/);
  assert.throws(() => createSession({ tracks, maxTools: 0 }), /budget/);
});

test("saved sessions replay for submitted, development and missing designs", () => {
  const submitted = createSession({ tracks, maxTools: 3 });
  submitted.call("simulate_plane", { design: sample });
  submitted.call("submit_final", { design: sample });
  const row = check(submitted);
  assert.equal(row.selection, "submitted");
  assert.ok(row.compositeScore > 0);
  assert.deepEqual([row.usage.inputTokens, row.usage.outputTokens, row.usage.reasoningTokens, row.usage.cachedTokens], [5, 3, 2, 7]);

  const development = createSession({ tracks, maxTools: 3 });
  development.call("simulate_plane", { design: sample });
  assert.equal(check(development).selection, "development");

  const text = [...events, { type: "text", part: { text: JSON.stringify(sample) } }];
  assert.equal(check(createSession({ tracks, maxTools: 3 }), { events: text }).selection, "raw-text");
  assert.equal(check(createSession({ tracks, maxTools: 3 })).code, "NO_SUBMISSION");
});

test("MCP messages work over HTTP and stdio", async (t) => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } };
  const session = createSession({ tracks, maxTools: 1 });
  const server = await serveHttp(session);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const post = (body, headers) => fetch(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { connection: "close", ...headers } });
  assert.equal((await (await post(init)).json()).result.protocolVersion, "2025-06-18");
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.equal((await (await post("{")).json()).error.code, -32700);
  assert.equal((await post(init, { origin: "https://example.com" })).status, 403);
  assert.equal((await fetch(url, { headers: { connection: "close" } })).status, 405);
  const called = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "inspect_geometry", arguments: { design: sample } } })).json();
  assert.equal(JSON.parse(called.result.content[0].text).ok, true);
  assert.equal(handleMessage(session, { id: 3, method: "tools/call", params: { name: "bash" } }).error.code, -32602);

  const stdio = spawnSync(process.execPath, ["bench/mcp-server.mjs", "--tracks", "ceiling_cap"],
    { input: [init, { jsonrpc: "2.0", id: 2, method: "tools/list" }].map((m) => JSON.stringify(m)).join("\n"), encoding: "utf8" });
  const lines = stdio.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines[1].result.tools.map((x) => x.name), TOOLS.map((x) => x.name));
});

test("the sandbox gets no repository, credentials or built-in tools", () => {
  const args = sandboxArgs({ binary: "/bin/true", home: "/tmp/x", env: { OPENAI_API_KEY: "secret", HTTPS_PROXY: "http://proxy" } });
  assert.ok(args.includes("--clearenv") && !args.join(" ").includes("secret") && !args.join(" ").includes(process.cwd()));
  const { permission, agent, provider } = opencodeConfig({ system: "", port: 1, maxTools: 3, model: "a/b/c" });
  for (const p of [permission, agent.plane.permission]) assert.deepEqual(p, { "*": "deny", "paperplane_*": "allow" });
  assert.deepEqual(provider, { a: { models: { "b/c": {} } } });
});

test("an exhausted quota is recognised in the opencode log", () => {
  assert.equal(quotaError('level=ERROR error.error="AI_APICallError: Free usage limit reached. Free models"'), "Free usage limit reached");
  assert.equal(quotaError("level=INFO message=loop"), null);
});

// Drives the real opencode binary inside the sandbox with a scripted model. Set OPENCODE_BIN to run it.
test("sandboxed opencode reaches only the plane tools", { skip: !process.env.OPENCODE_BIN }, async (t) => {
  const offered = [];
  let system;
  const script = [["paperplane_simulate_plane", sample], ["paperplane_submit_final", sample]];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const step = body.tools?.length ? script[body.messages.filter((m) => m.role === "tool").length] : null;
    if (body.tools?.length) system = JSON.stringify(body.messages.filter((m) => m.role === "system"));
    if (body.tools?.length) offered.push(body.tools.map((x) => x.function.name).sort());
    const delta = step ? { role: "assistant", tool_calls: [{ index: 0, id: "c" + offered.length, type: "function", function: { name: step[0], arguments: JSON.stringify({ design: step[1] }) } }] }
      : { role: "assistant", content: "done" };
    const chunk = (d, finish) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(chunk(delta, null) + chunk({}, step ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { row, incomplete } = await runSession({ binary: process.env.OPENCODE_BIN, model: "local/fixture",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, tracks, maxTools: 3, advice: true, timeoutMs: 60000 });
  assert.equal(incomplete, undefined);
  assert.equal(row.selection, "submitted");
  assert.deepEqual(row.trace[0].tools.map((c) => c.name), ["simulate_plane", "submit_final"]);
  assert.match(system, /Hard Physical Rules/);
  assert.deepEqual(offered[0], ["paperplane_inspect_geometry", "paperplane_simulate_plane", "paperplane_submit_final"]);
});

test("practice mode is unlimited and cannot submit", () => {
  const log = [];
  const session = createSession({ tracks, practice: true, onCall: (c) => log.push(c.name) });
  for (let i = 0; i < 12; i++) assert.equal(session.call("inspect_geometry", { design: sample }).ok, true);
  assert.equal(log.length, 12);
  assert.deepEqual(session.tools.map((x) => x.name), ["inspect_geometry", "simulate_plane"]);
  assert.equal(handleMessage(session, { id: 1, method: "tools/call", params: { name: "submit_final" } }).error.code, -32602);
});

test("Harbor tasks state the time limit and do not name the benchmark to the agent", () => {
  const text = instruction({ track: "ceiling_cap", minutes: 7 });
  assert.match(text, /You have 7 minutes/);
  assert.doesNotMatch(text, /PaperPlaneBench/i);
  assert.match(taskToml({ slug: "ceiling-cap", track: "ceiling_cap", minutes: 7 }), /timeout_sec = 420\.0/);
});

test("the agent phase is offline unless a host is allowed", () => {
  const agent = (allowHosts) => taskToml({ slug: "x", track: "ceiling_cap", minutes: 7, allowHosts }).split("[agent]")[1].split("[verifier]")[0];
  assert.match(agent(), /network_mode = "no-network"/);
  assert.match(agent(["10.0.0.1"]), /network_mode = "allowlist"\nallowed_hosts = \["10\.0\.0\.1"\]/);
});

test("the plane command reaches the simulator service", async (t) => {
  const server = await serveHttp(createSession({ tracks, practice: true }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plane-"));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true }); });
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, ["bench/harbor/plane.mjs", ...args],
      { env: { ...process.env, PLANE_SIMULATOR: `http://127.0.0.1:${server.address().port}/mcp` } },
      (error, stdout) => resolve({ code: error?.code ?? 0, stdout }));
  });
  const file = path.join(dir, "plane.json");
  fs.writeFileSync(file, JSON.stringify(sample));
  const checked = await run("check", file);
  assert.equal(checked.code, 0);
  assert.equal(JSON.parse(checked.stdout).ok, true);
  fs.writeFileSync(file, JSON.stringify({ folds: [] }));
  assert.equal((await run("fly", file)).code, 1);
  assert.equal((await run("launch")).code, 2);
});
