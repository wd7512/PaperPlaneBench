// hrr's model proxy ignores HTTPS_PROXY. On a host that only reaches the internet through such a proxy, this
// loopback relay takes hrr's request and sends it on through it. Run with NODE_USE_ENV_PROXY=1 (Node 22.21+).
// Usage: node bench/harbor/relay.mjs <upstream url> <port>
import http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

// Only this one address is ever called, whatever the request asks for.
export function relay(upstream) {
  return http.createServer(async (req, res) => {
    if (req.method !== "POST") return res.writeHead(405).end();
    // When hrr hangs up, stop reading from the provider too.
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { host, connection, "content-length": length, "accept-encoding": encoding, ...headers } = req.headers;
      const out = await fetch(upstream, { method: "POST", headers, body: Buffer.concat(chunks), signal: abort.signal });
      // fetch has already decompressed the body.
      const back = Object.fromEntries([...out.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)));
      res.writeHead(out.status, back);
      if (out.body) await pipeline(Readable.fromWeb(out.body), res);
      else res.end();
    } catch (error) {
      if (abort.signal.aborted) return;
      console.error(`relay: ${error.cause?.code ?? error.message}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [upstream, port] = process.argv.slice(2);
  relay(upstream).listen(Number(port), "127.0.0.1");
}
