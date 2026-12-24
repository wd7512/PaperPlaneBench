// MCP server for the three agentic tools. The server owns the tool budget and the submitted design,
// so any MCP client (opencode, Claude Code, ...) gets the same limits as bench/agent.js.
// Usage: node bench/mcp-server.mjs [--tracks all|core|a,b] [--max-tools 10] [--feedback raw] [--port 8123]
// --practice serves inspect and simulate without a budget or submission, for wall-clock tasks (bench/harbor).
// --host and --log (one JSON line per call) support running it as a container.
// Speaks stdio by default and stateless streamable HTTP with --port. See bench/MCP.md.
import fs from "node:fs";
import http from "node:http";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { inspectGeometry } from "./schema.js";
import { ALL_TRACKS, CORE_TRACKS, judgeSubmission, stockFor } from "./judge.js";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const inputSchema = {
  type: "object",
  properties: { design: { type: "object", description: "The full PaperPlaneBench JSON plane specification." } },
  required: ["design"],
};
// Descriptions match bench/agent.js so that harnesses are compared on equal terms.
export const TOOLS = [
  { name: "inspect_geometry", inputSchema, description:
    "Validate a paper airplane JSON design and inspect its exact 3D folded bounds (mm), wingspan, length, area, aspect ratio, ply count, and CG-area offset without running flight simulation." },
  { name: "simulate_plane", inputSchema, description:
    "Run the realistic flexible-paper flight simulator on a design for the target track(s) and return distance, hang time, score (0-100), CG-area offset, range/peak, wing-tip flex, buckling, and diagnostics." },
  { name: "submit_final", inputSchema, description:
    "Submit your final optimized plane design for official held-out scoring and end the session." },
];

export const parseTracks = (t) => !t || t === "all" ? ALL_TRACKS : t === "core" ? CORE_TRACKS : t.split(",");

// One evaluation session. Final scores are never returned to the client.
export function createSession({ tracks = ALL_TRACKS, maxTools = 10, advice = true, model = "mcp", practice = false, onCall } = {}) {
  const microns = stockFor(tracks);
  if (!practice && (!Number.isSafeInteger(maxTools) || maxTools < 1)) throw Error("Invalid tool budget");
  if (practice) maxTools = Infinity;
  const session = { tools: practice ? TOOLS.filter((t) => t.name !== "submit_final") : TOOLS, calls: [], best: null, bestScore: -1, submitted: undefined, refused: 0, error: null };
  session.call = (name, args = {}) => {
    if (session.submitted !== undefined || session.calls.length >= maxTools) {
      session.refused++;
      return { ok: false, error: "The session is over: a design was submitted or the tool budget is used up. Stop here." };
    }
    const design = args?.design || args;
    let result;
    try {
      if (name === "inspect_geometry") result = inspectGeometry(design, { microns });
      else if (name === "simulate_plane") {
        const res = judgeSubmission(design, { tracks, meta: { model }, quick: true, advice });
        if (res.ok && res.compositeScore > session.bestScore) {
          session.best = design;
          session.bestScore = res.compositeScore;
        }
        result = { ok: res.ok, code: res.code || null, score: res.compositeScore, feedback: res.feedback };
      } else {
        session.submitted = design;
        result = { ok: true, status: "submitted" };
      }
    } catch (error) {
      session.error = error; // a solver failure, not the model's mistake
      throw error;
    }
    onCall?.({ name, args, result });
    if (practice) return result; // unlimited, so nothing is kept in memory
    session.calls.push({ name, args, result });
    return { ...result, toolCallsLeft: session.submitted !== undefined ? 0 : maxTools - session.calls.length };
  };
  return session;
}

// Returns a JSON-RPC response, or null for notifications.
export function handleMessage(session, msg) {
  const reply = (body) => ({ jsonrpc: "2.0", id: msg?.id ?? null, ...body });
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string")
    return reply({ error: { code: -32600, message: "Invalid request" } });
  if (msg.id === undefined) return null;
  if (msg.method === "ping") return reply({ result: {} });
  if (msg.method === "tools/list") return reply({ result: { tools: session.tools } });
  if (msg.method === "initialize") {
    const wanted = msg.params?.protocolVersion;
    return reply({ result: {
      protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
      capabilities: { tools: {} }, serverInfo: { name: "paperplanebench", version: "4.0.0" },
    } });
  }
  if (msg.method !== "tools/call") return reply({ error: { code: -32601, message: `Unknown method ${msg.method}` } });
  if (!session.tools.some((t) => t.name === msg.params?.name))
    return reply({ error: { code: -32602, message: `Unknown tool ${msg.params?.name}` } });
  try {
    const out = session.call(msg.params.name, msg.params.arguments ?? {});
    return reply({ result: { content: [{ type: "text", text: JSON.stringify(out) }] } });
  } catch (error) {
    return reply({ error: { code: -32603, message: `Simulator error: ${error.message}` } });
  }
}

const PARSE_ERROR = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };

// Listens on loopback unless told otherwise. Resolves with the server once it accepts connections.
export function serveHttp(session, port = 0, host = "127.0.0.1") {
  const server = http.createServer(async (req, res) => {
    // Browsers always send Origin on cross-site requests. No MCP client here needs it.
    if (req.headers.origin) return res.writeHead(403).end();
    if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    let out;
    try { out = handleMessage(session, JSON.parse(raw)); } catch { out = PARSE_ERROR; }
    if (!out) return res.writeHead(202).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const string = { type: "string" };
  const { values: v } = parseArgs({ options: { tracks: string, "max-tools": string, feedback: string, port: string, host: string, log: string,
    practice: { type: "boolean" } } });
  if (v.feedback && !["advice", "raw"].includes(v.feedback)) throw Error("Invalid feedback setting");
  const started = Date.now();
  if (v.log) fs.writeFileSync(v.log, "");
  const session = createSession({ tracks: parseTracks(v.tracks), maxTools: Number(v["max-tools"] ?? 10), advice: v.feedback !== "raw", practice: v.practice,
    onCall: v.log && ((call) => fs.appendFileSync(v.log, JSON.stringify({ seconds: (Date.now() - started) / 1000, ...call }) + "\n")) });
  if (v.port) {
    const server = await serveHttp(session, Number(v.port), v.host);
    console.error(`MCP server on http://127.0.0.1:${server.address().port}/mcp`);
  } else {
    for await (const line of readline.createInterface({ input: process.stdin })) {
      if (!line.trim()) continue;
      let out;
      try { out = handleMessage(session, JSON.parse(line)); } catch { out = PARSE_ERROR; }
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    }
  }
}
