import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { curve } from "./bench/harbor/curve.mjs";
import { relay } from "./bench/harbor/relay.mjs";
import { freeCard, jobFile, modelEnv, relayCard } from "./bench/harbor/study.mjs";
import sample from "./bench/submissions/sample-swept-needle.json" with { type: "json" };

test("the free-only key is lent to free models only", () => {
  const env = { openrouter_free_only_key: "k" };
  assert.equal(modelEnv("openrouter/a/b:free", env).OPENROUTER_API_KEY, "k");
  assert.equal(modelEnv("openrouter/a/b", env).OPENROUTER_API_KEY, undefined);
  assert.equal(modelEnv("openrouter/a/b:free", { ...env, OPENROUTER_API_KEY: "own" }).OPENROUTER_API_KEY, "own");
});

test("a free model without a shipped card gets one", () => {
  const card = freeCard("openrouter/a/b:free");
  assert.deepEqual([card.id, card.upstream_model, card.pricing.output], ["openrouter/a/b:free", "a/b:free", 0]);
});

test("the job runs every task with the asked repeats", () => {
  const job = jobFile({ name: "x", model: "m", repeats: 3, tasks: "/t", slugs: ["ceiling-cap"], machineCheck: "/c", containerHost: "1.2.3.4" });
  assert.deepEqual([job.repetitions, job.tasks.include, job.proxy.container_host], [3, ["ceiling-cap"], "1.2.3.4"]);
});

test("the relayed card gets its own id and a loopback address", () => {
  const { card, upstream } = relayCard({ id: "openrouter/a/b:free", upstream_model: "a/b:free", endpoints: ["https://example.com/api/v1/chat"] }, 9);
  assert.equal(upstream, "https://example.com/api/v1/chat");
  assert.deepEqual([card.id, card.upstream_model, card.endpoints], ["relayed/openrouter/a/b:free", "a/b:free", ["http://127.0.0.1:9/api/v1/chat"]]);
});

test("the curve counts flights and scores the best practice design on the final launches", () => {
  const fly = (seconds, score, ok = true) => ({ seconds, name: "simulate_plane", args: { design: sample }, result: { ok, score } });
  const rows = curve([{ name: "inspect_geometry" }, fly(1, 0, false), fly(2, 30), fly(3, 20)], "ceiling_cap");
  assert.deepEqual(rows.map((r) => [r.flights, r.practice, r.bestPractice]), [[1, 0, 0], [2, 30, 30], [3, 20, 30]]);
  assert.equal(rows[0].finalOfBest, 0);
  assert.ok(rows[1].finalOfBest > 0);
  assert.equal(rows[2].finalOfBest, rows[1].finalOfBest);
});

test("the relay sends requests to its one upstream and passes the reply back", async (t) => {
  const seen = [];
  const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${server.address().port}`)));
  const upstream = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push([req.url, req.headers.authorization, body]);
    res.writeHead(429, { "content-type": "application/json" }).end('{"error":1}');
  });
  const server = relay(`${await listen(upstream)}/v1/chat`);
  t.after(() => { for (const s of [server, upstream]) { s.closeAllConnections(); s.close(); } });
  const res = await fetch(`${await listen(server)}/anything`, { method: "POST", headers: { authorization: "Bearer k" }, body: "{}" });
  assert.deepEqual([res.status, await res.text()], [429, '{"error":1}']);
  assert.deepEqual(seen, [["/v1/chat", "Bearer k", "{}"]]);
});
