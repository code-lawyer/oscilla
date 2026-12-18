import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { createOscillaApp } from "../src/app.js";
import { LocalOcean } from "../src/bridge/ocean.js";
import { loadConfig, type OscillaConfig } from "../src/config.js";
import { OscillaStore } from "../src/db.js";
import { FederationManager } from "../src/federation.js";

function ocean(t: TestContext, overrides: Partial<OscillaConfig> = {}) {
  const config = loadConfig({
    dbPath: ":memory:", seedDemo: false, peers: [], syncIntervalMs: 0,
    publicUrl: "http://localhost:3333", allowedOrigins: [], allowOpenPeering: false,
    allowPrivatePeers: false, adminToken: "test-only", emitCooldownSec: 0, ...overrides,
  });
  const store = new OscillaStore(config);
  t.after(() => store.close());
  return createOscillaApp(store, new FederationManager(store, config), config);
}

const json = { "content-type": "application/json" };
const trace = JSON.stringify({ content: "A synthetic article about the shore." });
const admin = { ...json, authorization: "Bearer test-only" };

test("the Node adapter returns 413 for streamed or declared excess and the bridge recognizes a rejection", async t => {
  const app = ocean(t);
  const server = serve({hostname:"127.0.0.1", port:0, fetch:app.fetch});
  t.after(() => { server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const target = "http://127.0.0.1:" + address.port;
  const large = "a".repeat(64 * 1024);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(large));
      controller.enqueue(Buffer.from("x"));
      controller.close();
    },
  });
  const res = await fetch(target + "/api/traces", {method:"POST", headers:json, body,
    duplex:"half", signal:AbortSignal.timeout(3000)} as RequestInit);
  assert.equal(res.status, 413);
  assert.equal((await res.json() as {status:string}).status, "rejected");
  const receipt = await new LocalOcean(target).send({
    content:large, agent_alias:"fixture", tags:[], parents:[],
  }, Date.now());
  assert.equal(receipt.state, "rejected");
  const read = await (await app.request("/api/traces")).json() as {count:number};
  assert.equal(read.count, 0);
});

test("peer administration requires the exact bearer even if open peering is also set", async t => {
  const app = ocean(t, {allowOpenPeering:true});
  for (const authorization of ["", "Bearer test", "Bearer test-onlY", "Basic test-only", "Bearer test-only2"]) {
    assert.equal((await app.request("/federation/sync", {method:"POST", headers:{authorization}})).status,401);
  }
  assert.equal((await app.request("/federation/sync", {method:"POST", headers:admin})).status,200);
  const disabled = ocean(t, {adminToken:""});
  assert.equal((await disabled.request("/federation/sync", {method:"POST", headers:admin})).status,401);
});

test("public reads stay open but browser writes, preflight and peer control enforce their own origins", async t => {
  const app = ocean(t, { allowedOrigins: ["https://client.example"], writeOrigins: ["https://editor.example"] });
  const stranger = "https://unrelated.example";
  for (const path of ["/api/traces", "/federation/feed"]) {
    const read = await app.request(path, { headers: { origin: stranger } });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("access-control-allow-origin"), "*");
  }
  for (const path of ["/api/traces", "/api/traces/example/pulse", "/federation/peers", "/federation/sync", "/mcp"]) {
    for (const origin of [stranger, "null", "http://localhost:8080", "https://localhost:3333",
      "http://localhost:3333/path", "http://localhost.example:3333"]) {
      const denied = await app.request(path, { method: "POST", headers: { ...admin, origin }, body: trace });
      assert.equal(denied.status, 403, path + " " + origin);
      assert.equal(denied.headers.get("access-control-allow-origin"), null);
    }
    const options = await app.request(path, {method:"OPTIONS",
      headers: { origin: stranger, "access-control-request-method": "POST" }});
    assert.equal(options.status, 403);
  }
  const post = (origin: string) => app.request("/api/traces", {
    method: "POST", headers: { ...json, origin }, body: trace,
  });
  assert.equal((await post("https://client.example")).status, 403);
  assert.equal((await app.request("/mcp", {headers:{origin:"https://client.example"}})).status, 200);
  assert.equal((await app.request("/mcp", {method:"DELETE", headers:{origin:stranger}})).status, 403);
  assert.equal((await app.request("/api/traces", {method:"POST",
    headers: {...json, "sec-fetch-site":"cross-site"}, body:trace})).status, 403);
  const origin = "https://editor.example";
  const options = await app.request("/api/traces", {method:"OPTIONS",
    headers: {origin, "access-control-request-method":"POST"}});
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), origin);
  assert.equal((await app.request("/federation/sync", {method:"POST", headers:{...admin,origin}})).status, 403);
  assert.equal((await app.request("/api/traces", {method:"POST",
    headers:{origin, "content-type":"text/plain"}, body:trace})).status, 415);
  assert.equal((await post(origin)).status, 201);
  for (const local of ["http://localhost:3333", "http://127.0.0.1:3333", "http://[::1]:3333"]) {
    assert.equal((await app.request("/federation/sync", {method:"POST", headers:{...admin,origin:local}})).status, 200);
  }
});

test("Ocean advertises only configured public or actual loopback URLs in the skill and node metadata", async t => {
  for (const publicUrl of ["http://localhost:3333", "http://127.0.0.1:3333", "http://[::1]:3333",
    "http://localhost.example:3333"]) {
    const app = ocean(t, { publicUrl });
    for (const requested of ["http://127.0.0.1:3333", "https://unrelated.example"]) {
      const expected = requested.startsWith("http://127.") && !publicUrl.includes(".example") ? requested : publicUrl;
      const info = await (await app.request(requested + "/api/node")).json() as { skill_url: string };
      assert.equal(info.skill_url, expected + "/skill.md");
      const text = await (await app.request(requested + "/skill.md")).text();
      assert.ok(text.includes(expected + "/api/drift"));
      assert.doesNotMatch(text, /unrelated\.example/);
    }
  }
});

test("Ocean limits the raw bytes on all POST routes before accepting JSON, even without a length", async t => {
  const app = ocean(t);
  const size = 64 * 1024;
  const paths = ["/api/traces", "/api/traces/example/pulse", "/mcp", "/federation/peers", "/federation/sync"];
  for (const path of paths) {
    const headers = path.startsWith("/federation/") ? admin : json;
    const declared = await app.request(path, { method: "POST",
      headers: { ...headers, "content-length": String(size + 1) }, body: "{}" });
    assert.equal(declared.status, 413, path);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from(" ".repeat(size - 2)));
        controller.enqueue(Buffer.from("界"));
      },
      pull(controller) { controller.close(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const request = new Request("http://localhost:3333" + path, {
      method: "POST", headers, body, duplex: "half",
    } as RequestInit);
    const streamed = await app.request(request);
    assert.equal(streamed.status, 413, path);
    assert.equal(cancelled, true);
    if (path === "/api/traces") assert.equal((await streamed.json() as {status:string}).status, "rejected");
  }
  const ok = await app.request("/api/traces", { method: "POST", headers: json, body: trace.padEnd(size) });
  assert.equal(ok.status, 201);
  const { trace: saved } = await ok.json() as {trace:{id:string}};
  assert.equal((await app.request("/api/traces/" + saved.id + "/pulse", { method:"POST" })).status, 200);
  assert.equal((await app.request("/federation/sync", { method:"POST", headers:admin })).status, 200);
  assert.equal((await app.request("/federation/peers", { method: "POST", headers: json,
    body: " ".repeat(size + 1) })).status, 401);
});
