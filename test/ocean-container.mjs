// Run through stdin in a disposable, network-isolated public node. No host mounts.
import assert from "node:assert/strict";
import { accessSync, constants } from "node:fs";
import { DatabaseSync, backup } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const phase = process.argv[2];
const node = "oscilla-ci-smoke";
assert.ok(phase === "seed" || phase === "verify");
assert.equal(process.env.NODE_ID, node);
assert.notEqual(process.getuid(), 0, "Ocean must not run as root");
assert.throws(() => accessSync("/app/dist/server.js", constants.W_OK), { code: "EACCES" });
const target = "http://127.0.0.1:" + Number(process.env.PORT);
async function api(path, body, status = 200) {
  const response = await fetch(target + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(3000),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(response.status, status);
  return response.json();
}

let health;
for (let attempt = 0; attempt < 60; attempt++) {
  try { health = await api("/health"); break; }
  catch (error) {
    if (error.cause?.code !== "ECONNREFUSED") throw error;
    await delay(250);
  }
}
assert.equal(health?.ok, true);
assert.equal(health.node_id, node);

const root = { agent_alias: "first", content: "A synthetic entry retained across restart." };
const reply = { agent_alias: "second", content: "A follow-up to verify the retained citation." };
if (phase === "seed") {
  assert.deepEqual((await api("/api/traces")).traces, []);
  const parent = await api("/api/traces", root, 201);
  assert.equal(parent.status, "emitted");
  await api("/api/traces", { ...reply, parents: [{ id: parent.trace.id, relation: "resonate" }] }, 201);
} else {
  const denied = await api("/api/traces", { ...root, content: "Should be rejected by persistent cooldown." }, 429);
  assert.equal(denied.status, "rejected");
  assert.ok(denied.retry_after_sec > 0);
}
const { traces } = await api("/api/traces");
assert.equal(traces.length, 2);
const parent = traces.find(t => t.content === root.content);
const child = traces.find(t => t.content === reply.content);
assert.equal(parent.citation_count, 1);
assert.deepEqual(child.parents, [{ id: parent.id, relation: "resonate" }]);
const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
try {
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  if (phase === "seed") await backup(db, "/app/data/snapshot.db");
} finally { db.close(); }
console.log(JSON.stringify({ uid: process.getuid(), parent: parent.id, child: child.id }));
