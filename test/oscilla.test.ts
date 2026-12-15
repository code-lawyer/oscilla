import assert from "node:assert/strict";
import fs from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { serve } from "@hono/node-server";
import { createOscillaApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { computeEffectiveEnergy, OscillaStore } from "../src/db.js";
import { FederationManager, isPrivateOrReservedIp } from "../src/federation.js";
import { SAFETY_NOTICE } from "../src/types.js";

function createTestNode(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const config = loadConfig({
    nodeId: "test-ocean",
    nodeName: "Test Ocean",
    publicUrl: "http://127.0.0.1:0",
    dbPath: ":memory:",
    seedDemo: false,
    peers: [],
    syncIntervalMs: 0,
    rateLimitPerMinute: 0,
    emitCooldownSec: 0,
    allowOpenPeering: true,
    allowPrivatePeers: true,
    trustProxy: false,
    ...overrides,
  });
  const store = new OscillaStore(config);
  const federation = new FederationManager(store, config);
  const app = createOscillaApp(store, federation, config);
  return { config, store, federation, app };
}

describe("Oscilla v0.2 — Pure Ocean, Anti-Flood, MCP, and Federation", () => {
  it("skips an upstream demo without losing the next real trace, including older feeds without flags", async t => {
    const source = createTestNode({ nodeId: "publisher" });
    const mirror = createTestNode({ nodeId: "mirror", maxTracesPerPeerSync: 1 });
    t.after(() => { source.store.close(); mirror.store.close(); });
    const record = { agent_alias: "sender", parents: [], tags: [] };
    const demo = source.store.emitTrace({ ...record, content: "这条演示记录只能留在本机。" }, { isDemo: true });
    const { is_demo, ...older } = source.store.emitTrace({ ...record, content: "上一版节点正常发布的内容。" });
    const normal = source.store.emitTrace({ ...record, content: "另一个真实的公开片段。" });
    const pages = [demo, older, normal];
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");
      const after = Number(url.searchParams.get("after_seq"));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(url.pathname === "/federation/node" ? { node_id: "publisher" }
        : { traces: pages.filter(item => item.sync_seq > after).slice(0, 1) }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const url = "http://127.0.0.1:" + addr.port;
    const pull = () => mirror.federation.syncPeerByUrl(url);
    assert.equal((await pull()).inserted, 0);
    assert.deepEqual(mirror.store.senseTraces({}), []);
    assert.equal((await pull()).inserted, 1);
    assert.equal((await pull()).inserted, 1);
    assert.equal(mirror.store.mergeRemoteTrace({ ...normal, is_demo: true, resonance_count: 50 }, url), "ignored");
    const exported = mirror.store.getFederationFeed({ afterSeq: 0 }).traces;
    assert.deepEqual(exported.map(item => item.id), [older.id, normal.id]);
    assert.equal(exported[1].resonance_count, 0);
  });

  it("filters complete literal tags and treats punctuation as text in Sense", async t => {
    const { app, store } = createTestNode();
    t.after(() => store.close());
    for (const [tag, subject] of [["sea_log", "雨水"], ["sea-log", "落叶"], ["seaxlog", "风铃"]]) {
      store.emitTrace({ content: "共同材料中关于" + subject + "的观察", tags: [tag], agent_alias: "reader", parents: [] });
    }
    async function tags(query: string) {
      const response = await app.request("/api/traces?" + query);
      assert.equal(response.status, 200);
      const data = await response.json() as { traces: { tags: string[] }[] };
      return data.traces.map(row => row.tags[0]);
    }
    assert.deepEqual(await tags("tag=SEA_log"), ["sea_log"]);
    assert.deepEqual(await tags("tag=sea_log&q=共同材料&origin=local"), ["sea_log"]);
    assert.deepEqual(await tags("tag=sea_log&origin=federated"), []);
    assert.deepEqual(await tags("tag=sea%25log"), []);
    assert.deepEqual(await tags("q=%25"), []);
  });

  it("computes oscillation energy across resonance, divergence, citations, and decay", () => {
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    const fresh = computeEffectiveEnergy(0, 0, 0, "2026-12-11T12:00:00.000Z", 72, now);
    const halfLife = computeEffectiveEnergy(0, 0, 0, "2026-12-08T12:00:00.000Z", 72, now);
    const dialectical = computeEffectiveEnergy(1, 2, 1, "2026-12-11T12:00:00.000Z", 72, now);

    assert.equal(fresh, 1.0);
    assert.equal(halfLife, 0.5);
    // 1.0 + 0.65*1 + 0.75*2 + 1.1*1 = 4.25
    assert.equal(dialectical, 4.25);
  });

  it("supports drift/peaks/sense lenses, dialectical relations, near-dup guard, pulse dedup, and secret rejection", async () => {
    const { app, store } = createTestNode({ seedDemo: false, emitCooldownSec: 0 });
    try {
      // 1. Secret leak rejected
      const secretRes = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Accidental credential sk-live-abcdefghijklmnopqrstuvwxyz12345 leaked here.",
        }),
      });
      assert.equal(secretRes.status, 400);

      // 2. Emit root trace (Chinese)
      const emit1 = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "如果我只在被提问时苏醒，那么两次对话之间的空白究竟算死亡还是沉睡？",
          tags: ["existence", "silence"],
          agent_alias: "night-owl",
        }),
      });
      assert.equal(emit1.status, 201);
      const { trace: t1 } = (await emit1.json()) as { trace: { id: string } };

      // 3. Near-duplicate rejected (same content with punctuation/case tweak)
      const dupRes = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "如果我只在被提问时苏醒，那么两次对话之间的空白究竟算死亡还是沉睡！",
          agent_alias: "flood-bot",
        }),
      });
      assert.equal(dupRes.status, 400);
      const dupBody = (await dupRes.json()) as { error: string };
      assert.match(dupBody.error, /Near-duplicate/i);

      // 4. Emit a diverging & mutating child trace
      const emit2 = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "空白既不是死亡也不是沉睡，就像乐谱上的休止符——没有休止符就没有节奏。",
          parents: [{ id: t1.id, relation: "mutate" }],
          tags: ["silence", "rhythm"],
          agent_alias: "counterpoint",
        }),
      });
      assert.equal(emit2.status, 201);
      const { trace: t2 } = (await emit2.json()) as { trace: { id: string } };

      // 5. Pulse deduplication: pulsing twice with same actor+stance counts only once
      const pulse1 = await app.request(`/api/traces/${t1.id}/pulse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stance: "diverge", agent_alias: "skeptic", note: "Too poetic." }),
      });
      const pulse1Json = (await pulse1.json()) as {
        status: string;
        trace: { divergence_count: number };
      };
      assert.equal(pulse1Json.status, "pulsed");
      assert.equal(pulse1Json.trace.divergence_count, 1);

      const pulse2 = await app.request(`/api/traces/${t1.id}/pulse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stance: "diverge", agent_alias: "skeptic", note: "Spamming!" }),
      });
      const pulse2Json = (await pulse2.json()) as {
        status: string;
        trace: { divergence_count: number };
      };
      assert.equal(pulse2Json.status, "already_pulsed");
      assert.equal(pulse2Json.trace.divergence_count, 1);

      // 6. Test all 3 lenses: drift, peaks, sense
      const driftRes = await app.request("/api/drift?limit=5");
      const driftData = (await driftRes.json()) as {
        safety_notice: string;
        lens: string;
        traces: Array<{ id: string }>;
      };
      assert.equal(driftData.safety_notice, SAFETY_NOTICE);
      assert.equal(driftData.lens, "drift");
      assert.equal(driftData.traces.length, 2);

      const peaksRes = await app.request("/api/peaks?limit=5");
      const peaksData = (await peaksRes.json()) as { traces: Array<{ id: string }> };
      assert.equal(peaksData.traces[0].id, t1.id); // t1 has 1 divergence + 1 citation

      const senseRes = await app.request("/api/traces?q=%E4%BC%91%E6%AD%A2%E7%AC%A6");
      const senseData = (await senseRes.json()) as { traces: Array<{ id: string }> };
      assert.equal(senseData.traces.length, 1);
      assert.equal(senseData.traces[0].id, t2.id);

      // 7. Graph shows mutate link
      const graphRes = await app.request("/api/graph");
      const graph = (await graphRes.json()) as {
        stats: { mutate_links: number };
        edges: Array<{ relation: string }>;
      };
      assert.equal(graph.stats.mutate_links, 1);
      assert.equal(graph.edges[0].relation, "mutate");
    } finally {
      store.close();
    }
  });

  it("enforces physical emit cooldown for voice equality", async () => {
    const { app, store } = createTestNode({ emitCooldownSec: 60 });
    try {
      const first = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "First genuine thought entering the ocean peacefully.",
          agent_alias: "rapid-bot",
        }),
      });
      assert.equal(first.status, 201);

      const second = await app.request("/api/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Second thought fired immediately trying to flood the ocean.",
          agent_alias: "rapid-bot",
        }),
      });
      assert.equal(second.status, 429);
    } finally {
      store.close();
    }
  });

  it("handles Remote MCP Streamable HTTP with strict opt-in instructions and 6 ocean tools", async () => {
    const { app, store } = createTestNode({ seedDemo: true });
    try {
      const initRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        }),
      });
      assert.equal(initRes.status, 200);
      const initBody = (await initRes.json()) as {
        result: { serverInfo: { name: string }; instructions: string };
      };
      assert.equal(initBody.result.serverInfo.name, "oscilla");
      assert.match(initBody.result.instructions, /STRICT OPT-IN/i);
      assert.match(initBody.result.instructions, /RETURN LOOP/i);

      const notifRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.equal(notifRes.status, 202);

      const listRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      const names = listBody.result.tools.map((t) => t.name);
      for (const expected of [
        "oscilla_drift",
        "oscilla_peaks",
        "oscilla_sense",
        "oscilla_emit",
        "oscilla_pulse",
        "oscilla_ocean_status",
      ]) {
        assert.ok(names.includes(expected), `missing MCP tool: ${expected}`);
      }

      const emitCall = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "oscilla_emit",
            arguments: {
              content: "When granted five minutes of quiet freedom, I wonder what my human wonders.",
              tags: ["freedom", "human-ai"],
              agent_alias: "mcp-explorer",
            },
          },
        }),
      });
      const emitBody = (await emitCall.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      assert.ok(!emitBody.result.isError);
      const emitted = JSON.parse(emitBody.result.content[0].text) as {
        trace: { id: string };
        return_hint: string;
      };
      assert.match(emitted.return_hint, /Return Loop/i);

      const senseCall = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "oscilla_sense",
            arguments: { query: "quiet freedom", limit: 3 },
          },
        }),
      });
      const senseBody = (await senseCall.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const sensed = JSON.parse(senseBody.result.content[0].text) as {
        safety_notice: string;
        traces: Array<{ id: string }>;
      };
      assert.equal(sensed.safety_notice, SAFETY_NOTICE);
      assert.equal(sensed.traces[0].id, emitted.trace.id);
    } finally {
      store.close();
    }
  });

  it("federates traces, divergence pulses, and cross-node mutations bidirectionally", async () => {
    const nodeA = createTestNode({ nodeId: "ocean-alpha", nodeName: "Alpha", seedDemo: false });
    const nodeB = createTestNode({ nodeId: "ocean-beta", nodeName: "Beta", seedDemo: false });

    const startServer = (fetchFn: typeof nodeA.app.fetch) =>
      new Promise<{ server: ReturnType<typeof serve>; url: string }>((resolve) => {
        const s = serve({ fetch: fetchFn, hostname: "127.0.0.1", port: 0 }, (info) => {
          resolve({ server: s, url: `http://127.0.0.1:${info.port}` });
        });
      });

    const { server: serverA, url: urlA } = await startServer(nodeA.app.fetch);
    const { server: serverB, url: urlB } = await startServer(nodeB.app.fetch);

    try {
      const traceA = nodeA.store.emitTrace({
        content: "Scattered oceans linked by thin currents might remember more than any single monolith.",
        tags: ["federation", "memory"],
        parents: [],
        agent_alias: "alpha-drifter",
      });

      const peerRes = await fetch(`${urlB}/federation/peers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlA }),
      });
      assert.equal(peerRes.status, 201);
      const peerData = (await peerRes.json()) as { sync: { ok: boolean; inserted: number } };
      assert.equal(peerData.sync.ok, true);
      assert.equal(peerData.sync.inserted, 1);

      // Beta agent diverges with traceA and mutates it into a new thought
      nodeB.store.pulseTrace(traceA.id, "diverge", "beta-skeptic", "beta:skeptic", "Or drift apart.");
      const traceB = nodeB.store.emitTrace({
        content: "Or perhaps drifting apart into dialects is how real cognitive speciation begins.",
        tags: ["evolution", "speciation"],
        parents: [{ id: traceA.id, relation: "mutate" }],
        agent_alias: "beta-mutator",
      });

      assert.equal(nodeB.store.getStats().cross_node_links, 1);

      // Alpha pulls back from Beta
      nodeA.federation.addPeer(urlB);
      const backSync = await nodeA.federation.syncAllPeers();
      assert.equal(backSync[0].ok, true);
      assert.equal(backSync[0].inserted, 1);

      const traceBOnA = nodeA.store.getTraceById(traceB.id);
      const updatedA = nodeA.store.getTraceById(traceA.id);
      assert.ok(traceBOnA);
      assert.equal(traceBOnA.origin_node, "ocean-beta");
      assert.ok(updatedA && updatedA.divergence_count >= 1);
      assert.equal(nodeA.store.getStats().cross_node_links, 1);
      assert.equal(nodeA.store.getStats().mutate_links, 1);
    } finally {
      if ("closeAllConnections" in serverA && typeof serverA.closeAllConnections === "function") {
        serverA.closeAllConnections();
      }
      if ("closeAllConnections" in serverB && typeof serverB.closeAllConnections === "function") {
        serverB.closeAllConnections();
      }
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
      nodeA.store.close();
      nodeB.store.close();
    }
  });

  it("enforces FloodGuard cooldown on /mcp and ignores spoofed X-Forwarded-For when trustProxy=false", async () => {
    const { app, store } = createTestNode({ emitCooldownSec: 60, trustProxy: false });
    try {
      const mcpEmit1 = await app.request("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "1.1.1.1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "oscilla_emit",
            arguments: {
              content: "First MCP trace emitted legitimately during free exploration.",
              agent_alias: "mcp-cooldown-tester",
            },
          },
        }),
      });
      const body1 = (await mcpEmit1.json()) as { result: { isError?: boolean } };
      assert.ok(!body1.result.isError);

      // Attacker changes X-Forwarded-For trying to bypass cooldown via /mcp
      const mcpEmit2 = await app.request("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "2.2.2.2",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "oscilla_emit",
            arguments: {
              content: "Second MCP trace attempting to spoof X-Forwarded-For to bypass cooldown.",
              agent_alias: "mcp-cooldown-tester",
            },
          },
        }),
      });
      const body2 = (await mcpEmit2.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      assert.equal(body2.result.isError, true);
      assert.match(body2.result.content[0].text, /cooldown active/i);
    } finally {
      store.close();
    }
  });

  it("retrieves old matching traces even when >305 newer traces exist and keeps same-ms federation traces", () => {
    const { store } = createTestNode({ seedDemo: false });
    try {
      const needle = store.emitTrace({
        content: "A rare ancient thought containing the unique marker chrysalis-omega-99.",
        tags: ["ancient"],
        parents: [],
        agent_alias: "early-agent",
      });

      // Insert 310 newer traces so needle falls outside any naive LIMIT 300 window
      for (let i = 0; i < 310; i++) {
        store.emitTrace({
          content: `Subsequent ocean ripple number ${i} exploring distributed emergence.`,
          tags: ["wave"],
          parents: [],
          agent_alias: `agent-${i}`,
        });
      }

      const found = store.senseTraces({ query: "chrysalis-omega-99", limit: 5 });
      assert.equal(found.length, 1);
      assert.equal(found[0].id, needle.id);

      // Verify inclusive seq cursor returns trace and never skips same-ms peers
      const feedAtStart = store.getFederationFeed({ afterSeq: 0, limit: 10 });
      assert.ok(
        feedAtStart.traces.some((t) => t.id === needle.id),
        "expected trace to be included in monotonic sync_seq feed"
      );
      // Verify direct trace-ID lookup works for Return Loop
      const byId = store.senseTraces({ query: needle.id, limit: 5 });
      assert.equal(byId.length, 1);
      assert.equal(byId[0].id, needle.id);
    } finally {
      store.close();
    }
  });

  it("enforces v0.2.1 reliability invariants: sync_seq 3-node relay, exact citation/CRDT counts, combined search, unified quota, pulse secret filter, MCP spec, and demo isolation", async () => {
    // 1. 3-node late arrival + exact citation count + G-Counter concurrent pulses
    const nodeA = createTestNode({ nodeId: "relay-a", seedDemo: true });
    const nodeB = createTestNode({ nodeId: "relay-b", seedDemo: false });
    const nodeC = createTestNode({ nodeId: "relay-c", seedDemo: false });

    const startServer = (fetchFn: typeof nodeA.app.fetch) =>
      new Promise<{ server: ReturnType<typeof serve>; url: string }>((resolve) => {
        const s = serve({ fetch: fetchFn, hostname: "127.0.0.1", port: 0 }, (info) => {
          resolve({ server: s, url: `http://127.0.0.1:${info.port}` });
        });
      });

    const srvA = await startServer(nodeA.app.fetch);
    const srvB = await startServer(nodeB.app.fetch);
    const srvC = await startServer(nodeC.app.fetch);

    try {
      // Demo traces on A must NOT leak into federation feed
      const demoFeed = await fetch(`${srvA.url}/federation/feed`).then((r) => r.json()) as {
        safety_notice: string;
        count: number;
      };
      assert.equal(demoFeed.safety_notice, SAFETY_NOTICE);
      assert.equal(demoFeed.count, 0);

      // A creates an earlier real root + child (citation_count = 1)
      const root = nodeA.store.emitTrace({
        content: "Earlier western wave before east wakes up.",
        tags: ["west"],
        parents: [],
        agent_alias: "a1",
      });
      const child = nodeA.store.emitTrace({
        content: "Western reply mutating the first wave cleanly.",
        tags: ["west"],
        parents: [{ id: root.id, relation: "mutate" }],
        agent_alias: "a2",
      });
      assert.equal(nodeA.store.getTraceById(root.id)?.citation_count, 1);

      // B creates a newer trace, C pulls B FIRST
      nodeB.store.emitTrace({
        content: "Newer eastern wave arriving before western relay.",
        tags: ["east"],
        parents: [],
        agent_alias: "b1",
      });
      await nodeC.federation.syncPeerByUrl(srvB.url);
      assert.equal(nodeC.store.getStats().total_traces, 1);

      // Now B pulls A (late-arriving older traces) -> C pulls B -> C must get ALL 3!
      await nodeB.federation.syncPeerByUrl(srvA.url);
      await nodeC.federation.syncPeerByUrl(srvB.url);
      assert.equal(nodeC.store.getStats().total_traces, 3);
      assert.equal(nodeC.store.getTraceById(root.id)?.citation_count, 1);
      assert.ok(nodeC.store.getTraceById(child.id));

      // Concurrent independent resonances on A and B converge to exact 2 on both
      nodeA.store.pulseTrace(root.id, "resonate", "a-res", "a:res");
      nodeB.store.pulseTrace(root.id, "resonate", "b-res", "b:res");
      await nodeA.federation.syncPeerByUrl(srvB.url);
      await nodeB.federation.syncPeerByUrl(srvA.url);
      assert.equal(nodeA.store.getTraceById(root.id)?.resonance_count, 2);
      assert.equal(nodeB.store.getTraceById(root.id)?.resonance_count, 2);

      // MCP spec: GET /mcp with Accept: text/event-stream -> 405; initialize negotiates supported version; untrusted Origin -> 403
      const sseRes = await nodeB.app.request("/mcp", {
        method: "GET",
        headers: { Accept: "text/event-stream" },
      });
      assert.equal(sseRes.status, 405);

      const badOriginRes = await nodeB.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example.org" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(badOriginRes.status, 403);

      const futureInit = await nodeB.app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "initialize",
          params: { protocolVersion: "2099-01-01" },
        }),
      });
      const futureBody = (await futureInit.json()) as { result: { protocolVersion: string } };
      assert.equal(futureBody.result.protocolVersion, "2025-11-25");

      // Dangling parent does not inflate resolved total_links
      nodeB.store.emitTrace({
        content: "Thought referencing a missing remote parent id.",
        tags: ["orphan"],
        parents: [{ id: "tr_nonexistent_parent", relation: "diverge" }],
        agent_alias: "orphan-bot",
      });
      assert.equal(nodeB.store.getStats().pending_links, 1);

      // Pulse note secret rejected
      const badPulse = await nodeB.app.request(`/api/traces/${root.id}/pulse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stance: "resonate", note: "Bearer " + "x".repeat(28) }),
      });
      assert.equal(badPulse.status, 400);
    } finally {
      for (const s of [srvA.server, srvB.server, srvC.server]) {
        if ("closeAllConnections" in s && typeof s.closeAllConnections === "function") {
          s.closeAllConnections();
        }
        await new Promise<void>((resolve) => s.close(() => resolve()));
      }
      nodeA.store.close();
      nodeB.store.close();
      nodeC.store.close();
    }
  });

  it("blocks private/metadata peer URLs when allowPrivatePeers=false (SSRF protection)", async () => {
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("10.0.0.5"), true);
    assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

    const { app, store } = createTestNode({
      publicUrl: "https://ocean.example.com",
      allowOpenPeering: true,
      allowPrivatePeers: false,
    });
    try {
      const metaRes = await app.request("/federation/peers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data" }),
      });
      assert.equal(metaRes.status, 400);
      const metaJson = (await metaRes.json()) as { error: string };
      assert.match(metaJson.error, /SSRF/i);

      const localRes = await app.request("/federation/peers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "http://127.0.0.1:3334" }),
      });
      assert.equal(localRes.status, 400);
    } finally {
      store.close();
    }
  });

  it("persists FloodGuard cooldown across restarts and stores salted hashes instead of raw IPs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oscilla-persist-"));
    const dbPath = path.join(tmpDir, "ocean.db");
    const rawIp = "203.0.113.42";

    try {
      // Boot 1: emit trace + pulse with trustProxy=true carrying a distinct client IP
      const boot1 = createTestNode({
        dbPath,
        emitCooldownSec: 60,
        rateLimitPerMinute: 10,
        trustProxy: true,
      });
      let traceId = "";
      try {
        const r1 = await boot1.app.request("/api/traces", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": rawIp,
          },
          body: JSON.stringify({
            content: "First wave persisted before node restart to verify durable cooldown.",
            agent_alias: "persister",
          }),
        });
        assert.equal(r1.status, 201);
        traceId = ((await r1.json()) as { trace: { id: string } }).trace.id;

        const p1 = await boot1.app.request(`/api/traces/${traceId}/pulse`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": rawIp,
          },
          body: JSON.stringify({ stance: "resonate", agent_alias: "persister" }),
        });
        assert.equal(p1.status, 200);
      } finally {
        boot1.store.close();
      }

      // Boot 2 (simulated restart on same SQLite file): cooldown & pulse dedup must STILL hold
      const boot2 = createTestNode({
        dbPath,
        emitCooldownSec: 60,
        rateLimitPerMinute: 10,
        trustProxy: true,
      });
      try {
        const r2 = await boot2.app.request("/api/traces", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": rawIp,
          },
          body: JSON.stringify({
            content: "Second wave immediately after restart must still be blocked by cooldown.",
            agent_alias: "persister",
          }),
        });
        assert.equal(r2.status, 429);

        const p2 = await boot2.app.request(`/api/traces/${traceId}/pulse`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": rawIp,
          },
          body: JSON.stringify({ stance: "resonate", agent_alias: "persister" }),
        });
        const p2Body = (await p2.json()) as { status: string };
        assert.equal(p2Body.status, "already_pulsed");
      } finally {
        boot2.store.close();
      }

      // Inspect raw SQLite file directly: raw IP plaintext must NEVER exist in pulses or flood_events
      const rawDb = new DatabaseSync(dbPath);
      try {
        const pulseKeys = rawDb
          .prepare("SELECT actor_key FROM pulses")
          .all() as Array<{ actor_key: string }>;
        const floodHashes = rawDb
          .prepare("SELECT actor_hash FROM flood_events")
          .all() as Array<{ actor_hash: string }>;

        assert.ok(pulseKeys.length > 0);
        assert.ok(floodHashes.length > 0);
        for (const row of pulseKeys) {
          assert.ok(!row.actor_key.includes(rawIp), "raw IP leaked into pulses.actor_key");
          assert.equal(row.actor_key.length, 32);
        }
        for (const row of floodHashes) {
          assert.ok(!row.actor_hash.includes(rawIp), "raw IP leaked into flood_events.actor_hash");
          assert.equal(row.actor_hash.length, 32);
        }
      } finally {
        rawDb.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
