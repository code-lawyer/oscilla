import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { test, type TestContext } from "node:test";
import { createOscillaApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { OscillaStore } from "../src/db.js";
import { FederationManager, isPrivateOrReservedIp } from "../src/federation.js";

function local(t: TestContext, allowPrivatePeers = false) {
  const config = loadConfig({
    publicUrl: "https://node.test", nodeId: "test", dbPath: ":memory:", peers: [],
    syncIntervalMs: 0, seedDemo: false, allowPrivatePeers, adminToken: "test-only",
  });
  const store = new OscillaStore(config);
  t.after(() => store.close());
  return { config, store };
}

async function listen(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return addr.port;
}

test("a sync uses one validated DNS answer for both requests, and resolves again on the next sync", async t => {
  const { config, store } = local(t, true);
  const seen: string[] = [];
  const port = await listen(t, (req, res) => {
    seen.push(req.headers.host + new URL(req.url!, "http://localhost").pathname);
    res.end(JSON.stringify({ node_id: "remote", traces: [] }));
  });
  const queries: string[] = [];
  const manager = new FederationManager(store, config, async host => {
    queries.push(host);
    return queries.length === 1 ? [{ address: "127.0.0.1", family: 4 }] : [];
  });
  const app = createOscillaApp(store, manager, config);
  const host = "ocean.test:" + port;
  const response = await app.request("/federation/peers", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-only" },
    body: JSON.stringify({ url: "http://" + host + "/base/" }),
  });
  assert.equal(response.status, 201);
  assert.deepEqual(queries, ["ocean.test"]);
  assert.equal((await response.json() as { sync: { ok: boolean } }).sync.ok, true);
  assert.deepEqual(seen, [host + "/base/federation/node", host + "/base/federation/feed"]);
  assert.equal((await manager.syncAllPeers())[0].ok, false);
  assert.equal(queries.length, 2);
  assert.equal(seen.length, 2);
});

test("public peering checks all DNS answers and IP literals before adding a peer", async t => {
  const { config, store } = local(t);
  const manager = new FederationManager(store, config, async () => [
    { address: "93.184.216.34", family: 4 }, { address: "::ffff:7f00:1", family: 6 },
  ]);
  await assert.rejects(manager.addPeerAsync("https://mixed.test"), /SSRF/);
  for (const ip of ["::ffff:7f00:1", "2001:db8::1", "3fff:10::1", "2002::1", "ff02::1",
    "192.0.2.4", "198.18.0.2", "203.0.113.16", "192.88.99.1"]) {
    assert.ok(isPrivateOrReservedIp(ip), ip);
    await assert.rejects(manager.addPeerAsync("https://" + (ip.includes(":") ? "[" + ip + "]" : ip)), /SSRF/);
  }
  assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false);
  for (const base of ["https://user@remote.test", "https://remote.test/?q=1", "https://remote.test/#fragment",
    "https://NODE.test:443/"]) {
    assert.equal(manager.isValidPeerUrlSyntax(base), false, base);
  }
  assert.deepEqual(store.listPeers(), []);
});

test("peer requests reject redirects and bound declared and chunked replies", async t => {
  const { config, store } = local(t, true);
  const manager = new FederationManager(store, config);
  const seen: string[] = [];
  const port = await listen(t, (req, res) => {
    const path = req.url!.split("?")[0];
    seen.push(path);
    if (path.startsWith("/redirect/")) {
      res.writeHead(302, { location: "/other" }).end();
    } else if (path.startsWith("/oversize/")) {
      res.writeHead(200, { "content-length": 256 * 1024 + 1 }).end(" ".repeat(256 * 1024 + 1));
    } else if (path.endsWith("/feed")) {
      res.write(" ".repeat(2 * 1024 * 1024));
      res.end("{}");
    } else res.end(JSON.stringify({ node_id: "remote" }));
  });
  const pull = (path: string) => manager.syncPeerByUrl("http://127.0.0.1:" + port + path);
  assert.match((await pull("/redirect")).error!, /302/);
  assert.match((await pull("/oversize")).error!, /262144 byte limit/);
  assert.match((await pull("/stream")).error!, /2097152 byte limit/);
  assert.equal(seen.length, 4);
});

function trace(seq: number, node = "A") {
  const stamp = "2026-12-15T12:00:00Z";
  return { id: "tr_" + node + seq, origin_node: node, content: "Synthetic record " + seq,
    created_at: stamp, last_active_at: stamp, sync_seq: seq };
}

test("a replacement at the same URL cannot inherit a peer's sequence or timestamp", async t => {
  const { config, store } = local(t, true);
  let node = "A";
  const offsets: number[] = [];
  const port = await listen(t, (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname.endsWith("/node")) return void res.end(JSON.stringify({ node_id: node }));
    const after = Number(url.searchParams.get("after_seq"));
    offsets.push(after);
    res.end(JSON.stringify({ node_id: node, traces: [trace(1, node)].filter(v => v.sync_seq > after),
      next_seq: 1 }));
  });
  const manager = new FederationManager(store, config);
  const pull = () => manager.syncPeerByUrl("http://127.0.0.1:" + port);
  assert.equal((await pull()).inserted, 1);
  const original = store.listPeers()[0];
  for (node of ["B", ""]) {
    assert.equal((await pull()).ok, false);
    const peer = store.listPeers()[0];
    assert.equal(peer.status, "error");
    assert.equal(peer.node_id, "A");
    assert.equal(peer.last_cursor, original.last_cursor);
    assert.equal(peer.last_sync_seq, 1);
  }
  assert.deepEqual(offsets, [0]);
  node = "A";
  assert.equal((await pull()).ok, true);
  assert.deepEqual(offsets, [0, 1]);
});

test("reject inconsistent pages before merging and resume at the last accepted sequence", async t => {
  const { config, store } = local(t, true);
  const manager = new FederationManager(store, { ...config, maxTracesPerPeerSync: 1 });
  let page: object = {};
  const offsets: number[] = [];
  const port = await listen(t, (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname.endsWith("/node")) return void res.end(JSON.stringify({ node_id: "A" }));
    offsets.push(Number(url.searchParams.get("after_seq")));
    res.end(JSON.stringify({ node_id: "A", ...page }));
  });
  const pull = () => manager.syncPeerByUrl("http://127.0.0.1:" + port);
  for (page of [
    { traces: [trace(1), trace(2)], next_seq: 2 },
    { traces: [trace(1)], next_seq: 2 },
    { traces: [], next_seq: 1 },
    { traces: [trace(1)], count: 2 },
    { traces: [trace(1)], node_id: "B" },
    { traces: [trace(1.5)], next_seq: 1.5 },
    { traces: [trace(0)] }, { next_seq: 2 },
  ]) {
    assert.equal((await pull()).ok, false, JSON.stringify(page));
    assert.equal(store.listPeers()[0].last_sync_seq, 0);
    assert.equal(store.getStats().total_traces, 0);
  }
  assert.ok(offsets.every(v => v === 0));
  for (const seq of [1, 2, 5]) {
    page = { traces: [trace(seq)], next_seq: seq };
    assert.equal((await pull()).inserted, 1);
  }
  assert.deepEqual(offsets.slice(-3), [0, 1, 2]);
  page = { traces: [], next_seq: 5 };
  assert.equal((await pull()).ok, true);
  assert.equal(store.listPeers()[0].last_sync_seq, 5);
});
