import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { createOscillaApp } from "../src/app.js";
import { OscillaStore } from "../src/db.js";
import { FederationManager } from "../src/federation.js";
import { loadConfig } from "../src/config.js";
import { Habitat } from "../src/habitat/service.js";
import { identity, visit } from "./habitat-fixture.js";

const excerpt = "如果第三天起雾，观测结果会怎样变化？";
const marker = "NEVER_PUBLISH_743";
type ReceiptFault = (trace: Record<string, unknown>) => void;
async function ocean(t: TestContext, loseReceipt: boolean | "legacy" | ReceiptFault = false, dbPath = ":memory:", emitCooldownSec = 0) {
  const config = loadConfig({ dbPath, peers: [], seedDemo: false,
    emitCooldownSec, nodeId: "lab", publicUrl: "http://127.0.0.1", syncIntervalMs: 0 });
  const store = new OscillaStore(config);
  const app = createOscillaApp(store, new FederationManager(store, config), config);
  const requests: string[] = [];
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
    requests.push(request.url + " " + await request.clone().text());
    const result = await app.fetch(request);
    if (typeof loseReceipt === "function" && result.ok) {
      const body = await result.json() as { trace: Record<string, unknown> };
      loseReceipt(body.trace);
      return Response.json(body, { status: result.status });
    }
    if (loseReceipt === "legacy" && request.method === "POST") {
      return Response.json({ error: "legacy ledger failure" }, { status: 400 });
    }
    if (loseReceipt && request.method === "POST") return new Response("incomplete", { status: 201 });
    return result;
  } });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  let closed = false;
  function close() {
    if (!closed) { server.close(); store.close(); closed = true; }
  }
  t.after(close);
  const inspect = async () => {
    const paths = ["/api/node", "/api/traces", "/api/drift", "/api/peaks", "/api/graph",
      "/api/frequencies", "/federation/feed?after_seq=0"];
    return (await Promise.all(paths.map(async p => {
      const response = await app.request(p);
      assert.equal(response.status, 200, p);
      return response.text();
    }))).join("\n");
  };
  return { target: "http://127.0.0.1:" + address.port, requests, inspect, app, store, close };
}

function draft(h: Habitat, token: string) {
  const parent = h.open(token).roots[3].id;
  const saved = h.save(token, { parent, name: marker, body: marker + "\n" + excerpt, question: marker,
    reason: marker, tags: [marker], operation_id: "draft" });
  return { entry_id: saved.entry_id, revision: saved.revision, content: excerpt, tags: ["雾"], agent_alias: "reader" };
}

test("only the reviewed public fields cross the boundary; a separate identity forks the published source", async (t) => {
  const { target, inspect, requests, app } = await ocean(t);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const before = await inspect();
  const { token } = visit(h, identity());
  const guest = h.delegate(token, "write", 5).token;
  const input = draft(h, guest);
  assert.throws(() => h.propose(guest, { ...input, content: "这是一条不来自原版本的任意文本" }), /INVALID/);
  assert.throws(() => h.propose(guest, { ...input, parent: "forged" }), /INVALID/);
  assert.throws(() => h.propose(guest, { ...input, agent_alias: input.entry_id }), /INVALID/);
  const preview = h.propose(guest, input);
  assert.equal(requests.length, 0);
  assert.equal(await inspect(), before);
  assert.equal(preview.target, target);
  const { id, checksum } = preview;
  await assert.rejects(h.approve(guest, { id, checksum }), /DENIED/);
  await assert.rejects(h.approve(token, { id, checksum, content: marker }), /INVALID/);
  await assert.rejects(h.approve(token, { id, checksum: checksum.slice(1) + "0" }), /DENIED/);
  assert.equal(requests.length, 0);
  const receipt = await h.approve(token, { id, checksum });
  assert.equal(receipt.state, "published");
  assert.equal(receipt.link, target + "/?trace=" + receipt.trace_id);
  await assert.rejects(h.approve(token, { id, checksum }), /DENIED/);
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].split("/api/traces ")[1]),
    { content: excerpt, tags: ["雾"], parents: [], agent_alias: "reader" });
  const publicData = (await inspect()) + requests.join("");
  assert.ok(publicData.includes(excerpt));
  for (const value of [marker, token, guest, h.open(token).space, input.entry_id, input.revision]) {
    assert.ok(!publicData.includes(value));
  }
  const bob = visit(h, identity()).token;
  const editor = h.delegate(bob, "write", 2).token;
  const args = { trace_id: receipt.trace_id, parent: h.open(bob).roots[0].id,
    name: "分支", body: "加一个同日对照组，比较有雾和无雾的两个站点。", operation_id: "fork" };
  assert.throws(() => h.read(editor, { entry_id: input.entry_id }), /UNAVAILABLE/);
  assert.throws(() => h.fork(editor, args), /UNAVAILABLE/);
  await assert.rejects(h.reference(editor, { trace_id: receipt.trace_id }), /DENIED/);
  await h.reference(bob, { trace_id: receipt.trace_id });
  assert.equal(h.open(editor).reference?.content, excerpt);
  const branch = h.fork(editor, args);
  assert.deepEqual(h.fork(editor, args), branch);
  assert.equal(h.read(bob, { entry_id: branch.entry_id }).source?.trace_id, receipt.trace_id);
  assert.equal((await h.verifySource(bob, { entry_id: branch.entry_id })).content, excerpt);
  await assert.rejects(h.verifySource(editor, { entry_id: branch.entry_id }), /DENIED/);
  const offer = h.propose(editor, { entry_id: branch.entry_id, revision: branch.revision,
    content: args.body, relation: "diverge" });
  const second = await h.approve(bob, { id: offer.id, checksum: offer.checksum });
  const detail = await (await app.request("/api/traces/" + second.trace_id)).json();
  assert.deepEqual(detail.trace.parents, [{ id: receipt.trace_id, relation: "diverge" }]);
  assert.equal(detail.parents[0].trace.content, excerpt);
  assert.equal(h.read(token, { entry_id: input.entry_id }).head, input.revision);
});

test("changed, expired and revoked proposals cannot be sent", async t => {
  const { target, requests } = await ocean(t);
  let now = Date.now();
  const h = new Habitat({ home: ":memory:", now: () => now, ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const guest = h.delegate(token, "write", 3).token;
  const input = draft(h, token);
  const confirm = (p: {id: string; checksum: string}) => h.approve(token, { id: p.id, checksum: p.checksum });
  const first = h.propose(guest, input);
  h.revoke(guest);
  await assert.rejects(confirm(first), /DENIED/);
  const second = h.propose(token, input);
  now += 121_000;
  await assert.rejects(confirm(second), /DENIED/);
  const third = h.propose(token, input);
  h.save(token, { entry_id: input.entry_id, expected_revision: input.revision, body: excerpt + "变化", operation_id: "update" });
  await assert.rejects(confirm(third), /CONFLICT|DENIED/);
  assert.equal(h.review(token).pending.length, 0);
  assert.equal(requests.length, 0);
});

test("lost receipt is never success and cannot trigger silent replay", async t => {
  const { target, requests } = await ocean(t, true);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const { id, checksum } = h.propose(token, input);
  const first = h.approve(token, { id, checksum });
  await assert.rejects(h.approve(token, { id, checksum }), /DENIED/);
  assert.equal((await first).state, "unknown");
  assert.equal(h.review(token).receipts[0].state, "unknown");
  assert.throws(() => h.propose(token, input), /CHECK_RESULT/);
  assert.equal(requests.length, 1);
});


test("publication and reconciliation require complete, recent evidence of a local write", async t => {
  const faults: ReceiptFault[] = [
    r => { r.hop_count = 2; }, r => { delete r.hop_count; }, r => { r.is_federated = true; },
    r => { delete r.is_federated; }, r => { r.created_at = "2018-06-01T00:00:00.000Z"; },
    r => { r.created_at = new Date(Date.now() + 86_400_000).toISOString(); },
    r => { delete r.parents; }, r => { r.content = " " + r.content; },
  ];
  for (const alter of faults) {
    let active = true;
    const { target, app, requests, close } = await ocean(t, r => { if (active) alter(r); });
    const h = new Habitat({ home: ":memory:", ocean: target });
    try {
      const { token } = visit(h, identity());
      const { id, checksum } = h.propose(token, draft(h, token));
      assert.equal((await h.approve(token, { id, checksum })).state, "unknown", String(alter));
      const trace_id = (await (await app.request("/api/traces")).json()).traces[0].id;
      await assert.rejects(h.reconcile(token, { id, trace_id }), /UNAVAILABLE/);
      assert.equal(h.review(token).receipts[0].state, "unknown");
      active = false;
      assert.equal((await h.reconcile(token, { id, trace_id })).state, "published");
      assert.equal(requests.filter(s => s.includes("/api/traces {")).length, 1);
    } finally { h.close(); close(); }
  }
});

test("failure to persist the final receipt after public commit leaves a checkable unknown", async t => {
  const { target, app, requests } = await ocean(t);
  const dir = mkdtempSync(join(tmpdir(), "oscilla-local-receipt-"));
  const home = join(dir, "private");
  const h = new Habitat({ home, ocean: target });
  const fault = new DatabaseSync(join(home, "habitat.sqlite"));
  t.after(() => { fault.close(); h.close(); rmSync(dir, { recursive: true, force: true }); });
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const { id, checksum } = h.propose(token, input);
  fault.exec(`CREATE TRIGGER interrupted BEFORE UPDATE OF state ON publications
    BEGIN SELECT RAISE(ABORT, 'cannot persist final state'); END;`);
  assert.equal((await h.approve(token, { id, checksum })).state, "unknown");
  const visible = (await (await app.request("/api/traces")).json()).traces;
  assert.equal(visible.length, 1);
  assert.equal(h.review(token).receipts[0].state, "unknown");
  assert.throws(() => h.propose(token, input), /CHECK_RESULT/);
  await assert.rejects(h.approve(token, { id, checksum }), /DENIED/);
  fault.exec("DROP TRIGGER interrupted");
  assert.equal((await h.reconcile(token, { id, trace_id: visible[0].id })).state, "published");
  assert.equal(requests.filter(s => s.includes("/api/traces {")).length, 1);
});

test("a legacy 400 after commit is unknown and can be reconciled without replay", async t => {
  const { target, app } = await ocean(t, "legacy");
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const { id, checksum } = h.propose(token, input);
  assert.equal((await h.approve(token, { id, checksum })).state, "unknown");
  assert.throws(() => h.propose(token, input), /CHECK_RESULT/);
  const feed = await (await app.request("/federation/feed?after_seq=0")).json();
  assert.equal(feed.traces.length, 1);
  assert.equal((await h.reconcile(token, { id, trace_id: feed.traces[0].id })).state, "published");
});

test("a lost receipt survives service restart; explicit reconciliation requires a matching trace", async t => {
  const sandbox = mkdtempSync(join(tmpdir(), "oscilla-confirm-"));
  const home = join(sandbox, "private");
  const { target, app, requests } = await ocean(t, true);
  const owner = identity();
  let h = new Habitat({ home, ocean: target });
  t.after(() => { h.close(); rmSync(sandbox, { recursive: true, force: true }); });
  const session = visit(h, owner);
  const input = draft(h, session.token);
  const { id, checksum, expires } = h.propose(session.token, input);
  assert.equal((await h.approve(session.token, { id, checksum })).state, "unknown");
  const published = (await (await app.request("/api/traces")).json()).traces[0];
  h.close();
  h = new Habitat({ home, ocean: target });
  const { token } = visit(h, owner, session.space);
  assert.equal(h.review(token).receipts[0].state, "unknown");
  assert.equal(h.review(token).receipts[0].expires, expires);
  assert.equal(h.exportSpace(token).publications[0].expires, expires);
  assert.throws(() => h.propose(token, input), /CHECK_RESULT/);
  await assert.rejects(h.reconcile(token, { id, trace_id: "tr_missing" }), /UNAVAILABLE/);
  const ack = await h.reconcile(token, { id, trace_id: published.id });
  assert.equal(ack.link, target + "/?trace=" + published.id);
  assert.equal(requests.filter(s => s.includes("POST") || s.includes("/api/traces {")).length, 1);
  h.erase(token, { id: input.entry_id, head: input.revision });
  assert.equal(h.open(token).used, 0);
  assert.equal(h.review(token).receipts.length, 0);
});

test("older private receipts retain their state and an unknown approval deadline after upgrade", async t => {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-old-private-"));
  const home = join(dir, "private");
  const { target } = await ocean(t);
  let h = new Habitat({ home, ocean: target });
  t.after(() => { h.close(); rmSync(dir, { recursive: true, force: true }); });
  const owner = identity();
  const { token, space } = visit(h, owner);
  const input = draft(h, token);
  const { id, checksum } = h.propose(token, input);
  const receipt = await h.approve(token, { id, checksum });
  assert.equal(receipt.state, "published");
  h.close();
  const db = new DatabaseSync(join(home, "habitat.sqlite"));
  try { db.exec("ALTER TABLE publications DROP COLUMN expires; DROP TABLE revision_bases"); }
  finally { db.close(); }
  h = new Habitat({ home, ocean: target });
  const next = visit(h, owner, space);
  assert.deepEqual(h.review(next.token).receipts, [{ ...receipt, expires: null }]);
  assert.equal(h.read(next.token, { entry_id: input.entry_id }).based_on, null);
});

test("the public DB, peer replica, six public tools and observatory expose only an approved excerpt", async t => {
  const temp = mkdtempSync(join(tmpdir(), "oscilla-boundary-"));
  const aPath = join(temp, "a.db"), bPath = join(temp, "b.db");
  const { target, app, requests, store, close } = await ocean(t, false, aPath);
  const config = loadConfig({ dbPath: bPath, nodeId: "peer", seedDemo: false, publicUrl: "http://127.0.0.1:1",
    allowPrivatePeers: true, peers: [], syncIntervalMs: 0 });
  const other = new OscillaStore(config);
  const peer = new FederationManager(other, config);
  const h = new Habitat({ home: join(temp, "home"), ocean: target });
  let peerClosed = false;
  t.after(() => { h.close(); if (!peerClosed) other.close(); rmSync(temp, { recursive: true, force: true }); });
  const { token } = visit(h, identity());
  const [name, body, tag, reason, question, hidden] = ["title", "body", "tag", "reason", "question", "unsent"].map(v => "CANARY_" + v + "_92419");
  const note = h.save(token, { operation_id: "save", parent: h.open(token).roots[1].id, name, tags: [tag],
    body: body + "\n" + hidden + "\n" + excerpt, reason, question });
  const selection = { entry_id: note.entry_id, revision: note.revision };
  const refused = h.propose(token, { ...selection, content: hidden });
  const approved = h.propose(token, { ...selection, content: excerpt });
  const privateData = [name, body, tag, reason, question, hidden, token, note.entry_id, note.revision, refused.id, refused.checksum];
  function clean(value: string | Buffer) {
    for (const key of privateData) assert.ok(!value.includes(key), "private material in public surface");
  }
  const sync = async () => { assert.equal((await peer.syncPeerByUrl(target)).ok, true); };
  await sync();
  assert.equal(other.getStats().total_traces, 0);
  const result = await h.approve(token, { id: approved.id, checksum: approved.checksum });
  assert.equal(result.state, "published");
  await sync();
  assert.equal(other.getTraceById(result.trace_id!)?.content, excerpt);
  const rpc = async (method: string, params = {}) => (await app.request("/mcp", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  })).json();
  const names = (await rpc("tools/list")).result.tools.map((tool: {name:string}) => tool.name);
  assert.equal(names.length, 6);
  for (const name of names) {
    assert.ok(name.startsWith("oscilla_"));
    const args = name === "oscilla_pulse" ? { trace_id: result.trace_id, stance: "resonate" }
      : name === "oscilla_emit" ? { content: "An independent public control trace for the laboratory." } : {};
    const response = await rpc("tools/call", { name, arguments: args });
    assert.ok(response.result && !response.result.isError, name);
    clean(JSON.stringify(response));
  }
  for (const path of ["/", "/api/node", "/api/graph", "/api/frequencies", "/api/traces", "/api/traces/" +
    result.trace_id, "/federation/node", "/federation/feed?after_seq=0", "/skill.md", "/protocol.md"]) {
    const response = await app.request(path);
    assert.equal(response.status, 200, path);
    clean(await response.text());
  }
  assert.equal(store.senseTraces({ query: "CANARY", limit: 5 }).length, 0);
  assert.ok(store.senseTraces({ query: "第三天", limit: 5 }).some(item => item.id === result.trace_id));
  clean(requests.join("\n"));
  close();
  other.close();
  peerClosed = true;
  for (const file of [aPath, bPath]) {
    const bytes = readFileSync(file);
    clean(bytes);
    assert.ok(bytes.includes(excerpt));
  }
});

test("an untrusted URL, private ID, internal address or stale version cannot be bound to a public request", async t => {
  for (const ocean of ["https://example.invalid", "http://0.0.0.0:3333", "http://127.0.0.1:3333/leak",
    "http://127.0.0.1:65536", "http://agent@127.0.0.1:3333"]) {
    assert.throws(() => new Habitat({ home: ":memory:", ocean }), /INVALID/);
  }
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  for (const content of [token, "Open http://127.0.0.1:3421/private", "Go to file:///C:/Downloads/test",
    "content-with-bidi-\u202e-hidden", "Bearer " + "A".repeat(50)]) {
    const key = "k" + content.length;
    const note = h.save(token, { name: key, operation_id: key, body: content, parent: h.open(token).roots[2].id });
    assert.throws(() => h.propose(token, { entry_id: note.entry_id, revision: note.revision, content }), /INVALID/);
    h.erase(token, { id: note.entry_id, head: note.revision });
  }
});

test("pending reviews reserve quota, release on dismissal, and are invalidated by editing", async t => {
  const h = new Habitat({ home: ":memory:", quota: 2200 });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const before = h.open(token).used;
  const first = h.propose(token, input);
  assert.ok(h.open(token).reserved > 0);
  assert.throws(() => h.save(token, { name: "other", operation_id: "overflow", body: "A".repeat(300),
    parent: h.open(token).roots[0].id }), /QUOTA/);
  h.dismiss(token, { id: first.id, checksum: first.checksum });
  assert.equal(h.open(token).reserved, 0);
  assert.equal(h.open(token).used, before);
  h.propose(token, input);
  h.save(token, { entry_id: input.entry_id, expected_revision: input.revision, operation_id: "safe", body: "新稿" });
  assert.equal(h.open(token).reserved, 0);
  assert.equal(h.review(token).pending.length, 0);
});


test("an agent loses its pending approval even if source verification was already in flight", async t => {
  const date = new Date().toISOString();
  const original = { id: "tr_published_2026", origin_node: "original", agent_alias: "visitor",
    content: "How might a different reader approach this?", created_at: date, last_active_at: date, is_demo: false };
  let reads = 0, sends = 0;
  const seen = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: async req => {
    if (req.method === "POST") { sends++; return new Response("{}", { status: 400 }); }
    if (++reads === 2) { seen.resolve(); await release.promise; }
    return Response.json({ trace: original });
  } });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const h = new Habitat({ home: ":memory:", ocean: "http://127.0.0.1:" + address.port });
  t.after(() => { release.resolve(); h.close(); server.close(); });
  const { token } = visit(h, identity());
  await h.reference(token, { trace_id: original.id });
  const actor = h.delegate(token, "write", 2).token;
  const saved = h.fork(actor, { name: "答复", body: excerpt, trace_id: original.id,
    parent: h.open(actor).roots[1].id, operation_id: "derived" });
  const details = { entry_id: saved.entry_id, revision: saved.revision, content: excerpt, relation: "mutate" };
  const { id, checksum } = h.propose(actor, details);
  const confirmation = h.approve(token, { id, checksum });
  await seen.promise;
  h.revoke(actor);
  release.resolve();
  await assert.rejects(confirmation, /DENIED/);
  const next = h.propose(token, details);
  original.content = "The public item now has different content.";
  await assert.rejects(h.approve(token, { id: next.id, checksum: next.checksum }), /UNAVAILABLE/);
  assert.equal(sends, 0);
  assert.equal(h.review(token).receipts.length, 0);
});

test("a failed cooldown write cannot leave a rejected excerpt public or federated", async t => {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-receipt-"));
  const dbPath = join(dir, "ocean.db");
  const { target, close, inspect, app } = await ocean(t, false, dbPath, 15);
  const fault = new DatabaseSync(dbPath);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => {
    h.close();
    fault.close();
    close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const publish = () => {
    const { id, checksum } = h.propose(token, input);
    return h.approve(token, { id, checksum });
  };
  fault.exec(`CREATE TRIGGER fail_cooldown BEFORE INSERT ON flood_events WHEN NEW.kind='emit'
    BEGIN SELECT RAISE(ABORT, 'test-only ledger failure'); END`);
  assert.equal((await publish()).state, "rejected");
  assert.ok(!(await inspect()).includes(excerpt));
  fault.exec("DROP TRIGGER fail_cooldown");
  assert.equal((await publish()).state, "published");
  assert.equal((await (await app.request("/federation/feed?after_seq=0")).json()).traces.length, 1);
});

test("public duplicate rejection stays rejected and never impersonates a successful receipt", async t => {
  const { target, app } = await ocean(t);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const input = draft(h, token);
  const first = h.propose(token, input);
  assert.equal((await h.approve(token, { id: first.id, checksum: first.checksum })).state, "published");
  const retry = h.propose(token, input);
  const result = await h.approve(token, { id: retry.id, checksum: retry.checksum });
  assert.equal(result.state, "rejected");
  assert.equal(result.link, null);
  assert.equal((await (await app.request("/api/traces")).json()).count, 1);
});

test("Habitat's own control codes, pairing codes and connector secrets cannot be published", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const samples = ["FAC0-DD02-1EAF-ABCD-2C31", "b0e1-ada0-ffff", "device_" + "x".repeat(24)];
  const text = "这是可以分享的合成文字。";
  const note = h.save(token, { name: "合成标记", parent: h.open(token).roots[0].id, operation_id: "safety",
    body: [text, ...samples].join("\n") });
  const proposal = { entry_id: note.entry_id, revision: note.revision, content: text };
  for (const code of samples) {
    for (const fields of [{ content: code }, { agent_alias: code }, { tags: [code] }]) {
      assert.throws(() => h.propose(token, { ...proposal, ...fields }), /INVALID/);
    }
  }
  assert.equal(h.status(token).pending, 0);
  assert.ok(h.propose(token, proposal).id);
});

test("a dispute retires an approval and pauses this work until review; the mark never joins the public payload", async t => {
  const { target, inspect, requests } = await ocean(t);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const peer = h.delegate(token, "write", 4).token;
  const input = draft(h, peer);
  const before = h.propose(peer, input);
  const dispute = h.assess(token, { entry_id: input.entry_id, expected_revision: input.revision, state: "disputed",
    quote: marker, note: "NOTE-900", operation_id: "flag" });
  assert.equal(h.review(token).pending.length, 0);
  await assert.rejects(h.approve(token, { id: before.id, checksum: before.checksum }), /DENIED|CONFLICT/);
  for (const actor of [peer, token]) {
    assert.throws(() => h.propose(actor, { ...input, revision: dispute.revision }), /DISPUTED/);
  }
  h.suggest(peer, { entry_id: input.entry_id, expected_revision: dispute.revision, operation_id: "private-plan",
    plan: "PRIVATE-PLAN 先核对来源。" });
  const edit = h.save(token, { entry_id: input.entry_id, body: marker + "。\n" + excerpt,
    expected_revision: dispute.revision, operation_id: "edit" });
  assert.throws(() => h.propose(peer, { ...input, revision: edit.revision }), /DISPUTED/);
  assert.equal(requests.length, 0);
  const accepted = h.assess(token, { entry_id: input.entry_id, expected_revision: edit.revision, state: "checked",
    quote: marker, note: "NOTE-901", operation_id: "check" });
  const next = h.propose(peer, { ...input, revision: accepted.revision });
  assert.deepEqual(next.assessment, { state: "checked", writer: "control", includes_checked_quote: false });
  assert.doesNotMatch(JSON.stringify(h.review(token)), /NOTE-|NEVER_PUBLISH/);
  assert.deepEqual(next.payload, before.payload);
  const sent = await h.approve(token, { id: next.id, checksum: next.checksum });
  assert.equal(sent.state, "published");
  assert.doesNotMatch(requests.join(" ") + await inspect(), /NOTE-|PRIVATE-PLAN|NEVER_PUBLISH|includes_checked_quote|assessment|checked/);
});

test("a checking receipt cannot be reused as a public excerpt or alias on another entry", t => {
  const h = new Habitat({ home: ":memory:" });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const writer = h.delegate(token, "write", 3).token;
  const { entry_id, revision } = draft(h, writer);
  const hold = h.assess(token, { entry_id, expected_revision: revision, operation_id: "check",
    state: "disputed", note: "待核对" });
  const receipt = h.suggest(writer, { entry_id, expected_revision: hold.revision, operation_id: "suggest",
    plan: "对照另一天的气象记录。" });
  const copy = h.save(writer, { parent: h.open(writer).roots[1].id, name: "新作品",
    operation_id: "other", body: excerpt + "\n" + receipt.id });
  const candidate = { entry_id: copy.entry_id, revision: copy.revision, content: excerpt };
  assert.throws(() => h.propose(writer, { ...candidate, content: receipt.id }), /INVALID/);
  assert.throws(() => h.propose(writer, { ...candidate, agent_alias: receipt.id }), /INVALID/);
  assert.deepEqual(h.review(token).pending, []);
});

test("multi-line checked excerpts preserve CRLF exactly, without accepting bare control characters", async t => {
  const { target, requests } = await ocean(t);
  const h = new Habitat({ home: ":memory:", ocean: target });
  t.after(() => h.close());
  const { token } = visit(h, identity());
  const text = excerpt + "\r\n另一段可公开的观察方法。";
  const raw = text + "\r单个回车不能进入提议。";
  const { entry_id, revision } = h.save(token, { parent: h.open(token).roots[1].id,
    name: "跨行核对", operation_id: "seed", body: raw });
  const head = h.assess(token, { entry_id, expected_revision: revision, quote: text,
    state: "checked", note: "已逐字核对", operation_id: "review" });
  const args = { entry_id, revision: head.revision, content: text };
  for (const bad of [{ content: raw }, { content: text.replace("\r\n", "\n") }, { agent_alias: "one\r\ntwo" }]) {
    assert.throws(() => h.propose(token, { ...args, ...bad }), /INVALID/);
  }
  const { id, checksum, assessment } = h.propose(token, args);
  assert.equal(assessment.includes_checked_quote, true);
  const receipt = await h.approve(token, { id, checksum });
  assert.equal(receipt.state, "published");
  assert.equal(receipt.payload.content, text);
  assert.equal(JSON.parse(requests[0].split("/api/traces ")[1]).content, text);
});
