import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createPilot, loadPilot } from "../experimental/online/identity.js";

import { Desk } from "../experimental/online/desk.js";
import { Traffic } from "../experimental/online/host.js";
import { writeInvites } from "../experimental/online/invites.js";
import { authorize, nonce, open, seal } from "../web/lib/grants.mjs";

const origin = "https://pilot.example";
function folder(t: TestContext, desks: Desk[] = []) {
  const parent = mkdtempSync(join(tmpdir(), "oscilla-online-"));
  t.after(() => {
    for (const desk of desks) desk.close();
    rmSync(parent, { recursive: true, force: true, maxRetries: 3 });
  });
  return join(parent, "受邀 联调");
}
test("the online pilot only initializes new directories, binds the HTTPS site and never adopts local accounts", t => {
  const home = folder(t);
  assert.throws(() => createPilot(join(home, ".."), origin));
  for (const target of ["http://pilot.example", "https://pilot.example/path", "https://user@pilot.example",
    "https://127.0.0.1", "https://pilot.example:3341", "https://pilot.example?token=other"]) {
    assert.throws(() => createPilot(home, target));
  }
  const created = createPilot(home, origin);
  assert.ok(/^[\w-]{59}$/.test(created.issuer));
  assert.deepEqual(Object.keys(created).sort(), ["issuer", "origin"]);
  assert.throws(() => createPilot(home, origin));
  assert.throws(() => loadPilot(home, "https://other.example"));
  const pilot = loadPilot(home, origin);
  assert.equal(pilot.issuer,created.issuer);
  assert.equal(pilot.entries.length, 2);
  assert.notEqual(pilot.entries[0].space,pilot.entries[1].space);
});


function visitor(pilot: ReturnType<typeof loadPilot>, desk: Desk, role: "read" | "write") {
  const invite = desk.invites.find(x => x.role === role)!;
  const guest = authorize(invite.token, pilot.issuer, origin, "guest");
  function incoming(action: string, args: object = {}, proof?: string) {
    return seal(guest, nonce(), "in", Date.now() + 12_000, { action, args, proof });
  }
  return {
    incoming, guest,
    call(action: string, args: object = {}, proof?: string) {
      const request = incoming(action, args, proof);
      const reply = desk.handle(request);
      assert.equal(reply?.id, request.id);
      return open(guest, reply, "out");
    },
  };
}

test("invited visits are independent, scoped, single use on write, stoppable and persistent across rounds", t => {
  const desks: Desk[] = [];
  const home = folder(t, desks);
  createPilot(home, origin);
  const pilot = loadPilot(home, origin);
  const desk = new Desk(pilot, true);
  desks.push(desk);
  const [a, b] = pilot.entries.map(({space}) => ({space}));
  const w = visitor(pilot, desk, "write");
  const r = visitor(pilot, desk, "read");
  assert.equal(w.call("discover").items.length, 2);
  assert.equal(w.call("discover", { random: true }).items.length, 1);
  assert.equal(r.call("discover", { topic: "岩层" }).items[0].writable, false);
  assert.equal(r.call("enter", a).access, "read");
  assert.equal(r.call("prepare", a).error, "DENIED");
  assert.equal(w.call("prepare", a).error, "DENIED");
  const entered = w.call("enter", a);
  assert.equal(entered.access, "write");
  assert.equal(entered.expires, desk.expires);
  assert.equal(w.call("enter", b).error, "CONFLICT");
  assert.equal(w.call("guide", { ...a, path: "private" }).error, "INVALID");
  assert.equal(w.call("delete", a).error, "INVALID");
  const note = { ...a, operation_id: "save-once", body: "一段合成的测试作品" };
  assert.equal(w.call("remember", note).error, "DENIED");
  const { proof } = w.call("prepare", a);
  assert.equal(r.call("remember", note, proof).error, "DENIED");
  const request = w.incoming("remember", note, proof);
  assert.equal(desk.handle({ ...request, id: nonce() }), null);
  assert.equal(desk.handle({ ...request, guest: r.guest.id }), null);
  const result = open(w.guest, desk.handle(request), "out");
  assert.equal(result.status, "saved");
  assert.equal(desk.handle(request), null);
  assert.equal(w.call("remember", note, proof).error, "DENIED");
  assert.equal(w.call("remember", note, w.call("prepare", a).proof).revision, result.revision);
  assert.equal(r.call("guide", a).items.length, 1);
  const address = { ...a, entry_id: result.entry_id, revision: result.revision };
  const work = r.call("read", address);
  assert.equal(work.body, note.body);
  assert.equal(work.body_visit, entered.visit_id);
  const stale = w.call("prepare", a);
  assert.equal(w.call("leave", a).status, "left");
  assert.equal(w.call("enter", b).items.length, 0);
  assert.equal(w.call("remember", { ...note, ...b }, stale.proof).error, "DENIED");
  desk.disable(0);
  assert.equal(w.call("discover").items.length, 1);
  assert.equal(r.call("read", address).error, "OFFLINE");
  assert.equal(w.call("guide", b).items.length, 0);
  desk.enable(0);
  assert.equal(r.call("read", address).error, "DENIED");
  r.call("enter", a);
  assert.equal(r.call("read", address).body, note.body);
  desk.revoke("write");
  assert.equal(w.call("prepare", b).error, "DENIED");
  assert.equal(r.call("read", address).body, note.body);
  const old = r.incoming("read", address);
  desk.close();
  assert.equal(desk.handle(old), null);
  const next = new Desk(pilot, false);
  desks.push(next);
  assert.equal(next.handle(old), null);
  assert.deepEqual(next.invites.map(v => v.role), ["read"]);
  const later = visitor(pilot, next, "read");
  assert.equal(later.call("enter", a).items.length, 1);
  assert.equal(later.call("read", address).body, note.body);
  assert.equal(later.call("prepare", a).error, "DENIED");
});

test("guest files are private, limited to chosen roles and independently removable", () => {
  const expires = Date.now() + 1000;
  const files = writeInvites([
    { role: "read", token: "synthetic-read", expires, origin },
    { role: "write", token: "synthetic-write", expires, origin },
  ]);
  const { read, write } = files.paths;
  try {
    assert.deepEqual(Object.keys(files.paths), ["read", "write"]);
    assert.ok(read && write);
    assert.equal(JSON.parse(readFileSync(read, "utf8")).role, "read");
    files.remove("write");
    assert.ok(existsSync(read) && !existsSync(write));
    assert.deepEqual(Object.keys(files.paths), ["read"]);
  } finally { files.clear(); }
  assert.ok(!existsSync(read!));
});

test("the round budget combines send and receive and refuses excess before dispatch", () => {
  const budget = new Traffic();
  budget.add("sent", 128);
  budget.add("received", 4 * 1024 * 1024 - 128);
  assert.throws(() => budget.add("sent", 1), /QUOTA/);
  assert.throws(() => budget.add("received", 1), /QUOTA/);
  assert.equal(budget.sent, 128);
});
