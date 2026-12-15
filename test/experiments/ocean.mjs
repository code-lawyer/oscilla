// Test-only observer for an isolated, unseeded Ocean. Never point at production.
import { serve } from "@hono/node-server";
import { appendFileSync } from "node:fs";
import { createOscillaApp } from "../../dist/app.js";
import { OscillaStore } from "../../dist/db.js";
import { FederationManager } from "../../dist/federation.js";
import { loadConfig } from "../../dist/config.js";

const [label, port, peer, log] = process.argv.slice(2);
const local = n => "http://127.0.0.1:" + Number(n);
const config = loadConfig({
  port: Number(port), host: "127.0.0.1", publicUrl: local(port), nodeId: "lab-" + label,
  dbPath: ":memory:", seedDemo: false, peers: peer === "-" ? [] : [local(peer)],
  allowOpenPeering: false, allowPrivatePeers: true, syncIntervalMs: peer === "-" ? 0 : 1500,
  emitCooldownSec: 0, rateLimitPerMinute: 30, adminToken: "", trustProxy: false,
});
const store = new OscillaStore(config);
const federation = new FederationManager(store, config);
const app = createOscillaApp(store, federation, config);
serve({ hostname: config.host, port: config.port, fetch: async request => {
  if (request.method === "POST" && new URL(request.url).pathname === "/mcp") {
    const body = await request.clone().json();
    const response = await app.fetch(request);
    const event = { label, method: body.method, tool: body.params?.name, time: Date.now() };
    if (body.method === "tools/call") {
      event.args = body.params.arguments;
      const result = await response.clone().json();
      event.outcome = result.result?.isError || result.error ? "error" : "ok";
    }
    appendFileSync(log, JSON.stringify(event) + "\n");
    return response;
  }
  return app.fetch(request);
}});
federation.startLoop();
