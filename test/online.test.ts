import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { createPilot, loadPilot } from "../experimental/online/identity.js";

import { Desk } from "../experimental/online/desk.js";
import { host, pollDelay, Traffic } from "../experimental/online/host.js";
import { writeInvites } from "../experimental/online/invites.js";
import { authorize, lifetime, nonce, open, seal } from "../web/lib/grants.mjs";
import { rpc } from "../web/lib/rpc.mjs";
import { tools as spaceTools } from "../experimental/spaces/protocol.js";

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

function visitor(pilot: ReturnType<typeof loadPilot>, desk: Desk, role: "read" | "write", slot?: string) {
  const invite = desk.invites.find(x => x.role === role && (!slot || x.slot === slot))!;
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

test("two writers have separate visits and proofs, including after one invitation is revoked", t => {
  const desks: Desk[] = [];
  const home = folder(t, desks);
  createPilot(home, origin);
  const pilot = loadPilot(home, origin);
  const desk = new Desk(pilot, true);
  desks.push(desk);
  const a = { space: pilot.entries[0].space };
  const first = visitor(pilot, desk, "write");
  const next = desk.invite("write");
  const second = visitor(pilot, desk, "write", next.slot);
  const reader = visitor(pilot, desk, "read");
  assert.equal(next.slot, "write-2");
  assert.equal(next.expires, desk.expires);
  assert.notEqual(first.call("enter", a).visit_id, second.call("enter", a).visit_id);
  const note = { ...a, operation_id: "first", body: "Only the second author remains" };
  const left = first.call("prepare", a).proof;
  const right = second.call("prepare", a).proof;
  desk.revoke("write-1");
  assert.equal(first.call("remember", note, left).error, "DENIED");
  assert.equal(first.call("discover").error, "DENIED");
  assert.equal(second.call("remember", note, right).status, "saved");
  assert.equal(reader.call("enter", a).items.length, 1);
  assert.throws(() => desk.revoke("write-1"), /DENIED/);
  const replacement = desk.invite("write");
  assert.equal(replacement.slot, "write-3");
  const third = visitor(pilot, desk, "write", replacement.slot);
  assert.equal(third.call("guide", a).error, "DENIED");
  desk.revoke("write");
  assert.equal(third.call("enter", a).error, "DENIED");
  assert.equal(second.call("guide", a).error, "DENIED");
  assert.equal(reader.call("guide", a).items.length, 1);
  desk.close();
  assert.throws(() => desk.invite("read"), /DENIED/);
  const readOnly = new Desk(pilot, false);
  desks.push(readOnly);
  assert.throws(() => readOnly.invite("write"), /DENIED/);
  for (let i = 1; i < 16; i++) readOnly.invite("read");
  readOnly.revoke("read");
  assert.throws(() => readOnly.invite("read"), /LIMIT/);
});

test("a dropped read reply never authorizes a citation from guide IDs alone", t => {
  const desks: Desk[] = [];
  const home = folder(t, desks);
  createPilot(home, origin);
  const pilot = loadPilot(home, origin);
  const desk = new Desk(pilot, true);
  desks.push(desk);
  const w = visitor(pilot, desk, "write");
  const a = { space: pilot.entries[0].space };
  const save = (operation_id: string, references: object[] = []) => w.call("remember",
    { ...a, body: "Synthetic " + operation_id, operation_id, references }, w.call("prepare", a).proof);
  w.call("enter", a);
  save("original");
  w.call("leave", a);
  const item = w.call("enter", a).items[0];
  const ref = { entry_id: item.id, revision: item.head };
  const read = { ...a, ...ref };
  const request = w.incoming("read", read);
  let now = request.until - 2;
  const clock = t.mock.method(Date, "now", () => now++);
  try { assert.equal(desk.handle(request), null); }
  finally { clock.mock.restore(); }
  assert.match(save("reply", [ref]).error ?? "", /DENIED|INVALID/);
  // A successfully sealed reply can also be lost in transit.
  assert.ok(desk.handle(w.incoming("read", read)));
  assert.match(save("reply", [ref]).error ?? "", /DENIED|INVALID/);
  const { read_receipt } = w.call("read", read);
  assert.ok(read_receipt);
  const cite = { ...ref, read_receipt };
  assert.equal(save("reply", [{ ...ref, read_receipt: "x".repeat(43) }]).error, "DENIED");
  const reply = save("reply", [cite]);
  assert.equal(reply.status, "saved");
  assert.equal(save("reply", [cite]).revision, reply.revision);
  const back = w.call("read", { ...a, entry_id: reply.entry_id, revision: reply.revision });
  assert.deepEqual(back.references, [ref]);
  assert.equal(save("wrong-version", [{ ...ref, read_receipt: back.read_receipt }]).error, "DENIED");
  w.call("leave", a);
  w.call("enter", a);
  const fresh = w.call("read", read);
  assert.notEqual(fresh.read_receipt, read_receipt);
  assert.equal(save("stale", [cite]).error, "DENIED");
  assert.equal(w.call("guide", a).items.length, 2);
});

test("invited MCP advertises device limits and rejects invalid writes before contacting a host", async () => {
  const grant = { role: "write" };
  let calls = 0;
  const broker = { send() { calls++; throw new Error("unexpected broker call"); } };
  const request = (method: string, params = {}) => rpc({ jsonrpc: "2.0", id: 1, method, params }, grant, broker);
  type Field = { maxLength: number; pattern?: string; items: Field };
  const catalog = await request("tools/list") as
    { result: { tools: { name: string; inputSchema: { properties: Record<string, Field> } }[] } };
  const schema = catalog.result.tools.find(t => t.name === "space_remember")!.inputSchema.properties;
  assert.deepEqual([schema.name.maxLength, schema.tags.items.maxLength, schema.operation_id.maxLength], [96, 32, 80]);
  assert.ok(schema.operation_id.pattern);
  const base = { space: "room_" + "a".repeat(24), body: "sample" };
  for (const invalid of [{ name: "n".repeat(97) }, { tags: ["t".repeat(33)] }, { operation_id: "a".repeat(81) },
    { operation_id: "not valid" }, { name: "../bad" }, { body: "水".repeat(5500) }, { body: "   " },
    { references: [{ entry_id: "entry_" + "a".repeat(24), revision: "v_" + "b".repeat(24) }] }]) {
    assert.equal(spaceTools.remember.safeParse({ ...base, ...invalid }).success, false);
    const reply = await request("tools/call", { name: "space_remember", arguments: { ...base, ...invalid } }) as
      { result: { content: { text: string }[] } };
    assert.equal(JSON.parse(reply.result.content[0].text).error, "INVALID");
  }
  assert.equal(calls, 0);
});

test("MCP forwards exact-boundary notes and only receipt-backed references through the relay", async t => {
  const desks: Desk[] = [];
  const home = folder(t, desks);
  createPilot(home, origin);
  const pilot = loadPilot(home, origin);
  const desk = new Desk(pilot, true);
  desks.push(desk);
  const { guest } = visitor(pilot, desk, "write");
  let outgoing: ReturnType<Desk["handle"]>;
  const broker = {
    async send(_topic: string, packet: unknown) { outgoing = desk.handle(packet); },
    async take() { assert.ok(outgoing); return outgoing; },
  };
  const space = pilot.entries[0].space;
  async function call(name: string, fields: object = {}) {
    const result = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "space_" + name, arguments: { space, ...fields } } }, guest, broker) as
      { result: { content: { text: string }[] } };
    const value = JSON.parse(result.result.content[0].text);
    assert.equal(value.error, undefined);
    return value;
  }
  await call("enter");
  const note = { operation_id: "a_-0".repeat(20), name: "n".repeat(96), tags: ["水".repeat(32)],
    body: "文".repeat(5461) + "!" };
  const saved = await call("remember", note);
  const ref = { entry_id: saved.entry_id, revision: saved.revision };
  const original = await call("read", ref);
  assert.equal(original.body, note.body);
  const reply = await call("remember", { body: "reply", references: [{ ...ref, read_receipt: original.read_receipt }] });
  const back = await call("read", { entry_id: reply.entry_id, revision: reply.revision });
  assert.deepEqual(back.references, [ref]);
});

test("a deadline crossed while sealing a reply drops only that reply and never repeats a save", t => {
  const desks: Desk[] = [];
  const home = folder(t, desks);
  createPilot(home, origin);
  const pilot = loadPilot(home, origin);
  const desk = new Desk(pilot, true);
  desks.push(desk);
  const reader = visitor(pilot, desk, "read");
  const writer = visitor(pilot, desk, "write");
  const a = { space: pilot.entries[0].space };
  writer.call("enter", a);
  const note = { ...a, body: "A delayed receipt", operation_id: "delayed" };
  const proof = writer.call("prepare", a).proof;
  const start = Date.now();
  const until = start + 1000;
  const save = seal(writer.guest, nonce(), "in", until + 1000, { action: "remember", args: note, proof });
  const discovery = seal(reader.guest, nonce(), "in", until, { action: "discover", args: {} });
  // Time advances a millisecond at each read, crossing the deadline in the encoder.
  let time = until - 2;
  t.mock.method(Date, "now", () => time++);
  assert.equal(desk.handle(discovery), null);
  time = save.until - 2;
  assert.equal(desk.handle(save), null);
  assert.equal(desk.handle(save), null);
  const { items } = reader.call("enter", a);
  assert.equal(items.length, 1);
  assert.equal(reader.call("read", { ...a, entry_id: items[0].id, revision: items[0].head }).body, note.body);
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

test("adding and revoking a guest only touches that guest's private file", () => {
  const first = { role: "read" as const, token: "first", expires: Date.now() + 10_000, origin };
  const files = writeInvites([{ ...first, slot: "read-1" }]);
  const primary = files.paths["read-1"];
  let extra = "";
  try {
    extra = files.add({ ...first, slot: "read-2", token: "second" });
    assert.throws(() => files.add({ ...first, slot: "read-1", token: "overwrite" }));
    assert.throws(() => files.add({ ...first, slot: "../invalid" }));
    assert.throws(() => files.add({ ...first, slot: "write-1" }));
    assert.deepEqual(JSON.parse(readFileSync(primary, "utf8")), first);
    files.remove("read-1");
    assert.ok(!existsSync(primary));
    assert.equal(JSON.parse(readFileSync(extra, "utf8")).token, "second");
  } finally { files.clear(); }
  assert.ok(!existsSync(extra));
});

test("host commands keep legacy paths, revoke one slot or a role, and clear every extra file on stop",
  { timeout: 45000 }, async t => {
    const home = folder(t);
    createPilot(home, origin);
    const pilot = loadPilot(home, origin);
    const input = new PassThrough();
    type Event = { state: string; roles: string[]; guests: {slot: string; file: string}[]; read: string; write: string };
    const events: Event[] = [];
    let existing: string[] = [];
    let polls = 0;
    t.mock.method(globalThis, "fetch", async () =>
      ++polls === 1 ? Response.json({ message: null }) : new Response(null, { status: 401 }));
    await host(pilot, true, value => {
      const event = value as Event;
      events.push(event);
      if (event.state === "online") {
        queueMicrotask(() => input.write("invite read\ninvite write\nrevoke read-1\nrevoke write\nrevoke read-1\nstop\n"));
      }
      if (event.state === "status" && events.length === 5) {
        existing = events[2].guests.filter(g => existsSync(g.file)).map(g => g.slot);
      }
    }, input);
    const [online, , added, single, group, rejected] = events;
    assert.equal(online.read, online.guests[0].file);
    assert.equal(online.write, online.guests[1].file);
    assert.deepEqual(added.guests.map(g => g.slot), ["read-1", "write-1", "read-2", "write-2"]);
    assert.deepEqual(single.guests.map(g => g.slot), ["write-1", "read-2", "write-2"]);
    assert.deepEqual(group.roles, ["read"]);
    assert.deepEqual(existing, ["read-2"]);
    assert.equal(rejected.state, "rejected");
    assert.doesNotMatch(JSON.stringify(events), /os1\.|privateKey/);
    assert.ok(added.guests.every(g => !existsSync(g.file)));
  });

test("an idle host backs off, then responds at the active cadence after a guest arrives",
  { timeout: 45000 }, async t => {
    const home = folder(t);
    createPilot(home, origin);
    const pilot = loadPilot(home, origin);
    const input = new PassThrough();
    let credential: ReturnType<typeof authorize>;
    let metrics: { emptyPolls: number; replies: number; requests: number } | undefined;
    let polls = 0;
    const delays: number[] = [];
    const pause = async (ms: number) => { delays.push(ms); };
    t.mock.method(globalThis, "fetch", async (_url: string, {body}: {body: string}) => {
      const call = JSON.parse(body);
      if (call.op === "reply") {
        assert.equal(open(credential, call.message, "out").items.length, 2);
        return Response.json({delivered:true});
      }
      polls++;
      if (polls === 11) return Response.json({message:seal(credential, nonce(), "in",
        Date.now() + 12000, {action:"discover", args:{}})});
      if (polls === 12) input.write("stop\n");
      return Response.json({message:null});
    });
    await host(pilot, false, value => {
      const event = value as {state: string; read: string; emptyPolls: number; replies: number; requests: number};
      if (event.state === "online") {
        const invite = JSON.parse(readFileSync(event.read, "utf8"));
        credential = authorize(invite.token, pilot.issuer, origin, "guest");
      } else if (event.state === "metrics") metrics = event;
    }, input, pause);
    assert.deepEqual(delays, [650,650,650,650,1300,1300,1300,1300,2600,2600,650]);
    assert.equal(metrics?.replies, 1);
    assert.equal(metrics?.emptyPolls, 9);
    assert.equal(metrics?.requests, 13);
  });

test("a ten-minute idle session bounds short polls without depending on platform billing", () => {
  function count(rtt: number, delay: (idle: number) => number) {
    let elapsed = 0, polls = 0;
    // Include the initial signed poll and wait for each response before sleeping.
    while (elapsed < lifetime) elapsed += rtt + delay(polls++);
    return polls;
  }
  const scenarios = [0, 250, 500];
  assert.deepEqual(scenarios.map(ms => count(ms, () => 650)), [924, 667, 522]);
  assert.deepEqual(scenarios.map(ms => count(ms, pollDelay)), [236, 216, 198]);
});

test("three late replies do not stop reception but three consecutive transport failures do",
  { timeout: 45000 }, async t => {
    const home = folder(t);
    createPilot(home, origin);
    const pilot = loadPilot(home, origin);
    const input = new PassThrough();
    let guest: ReturnType<typeof authorize>;
    let file = "", polls = 0, replies = 0, interrupted = 0;
    let metrics: { discarded: number; replies: number } | undefined;
    t.mock.method(globalThis, "fetch", async (_url: string, { body }: { body: string }) => {
      const call = JSON.parse(body);
      if (call.op === "reply") {
        assert.equal(open(guest, call.message, "out").items.length, 2);
        return Response.json(++replies <= 3 ? { delivered: false, expired: true } : { delivered: true });
      }
      if (++polls === 1) return Response.json({ message: null });
      if (polls <= 3 || polls > 7) throw new Error("simulated network loss");
      return Response.json({ message: seal(guest, nonce(), "in", Date.now() + 12000, { action: "discover", args: {} }) });
    });
    await assert.rejects(host(pilot, false, value => {
      const event = value as { state: string; read: string; discarded: number; replies: number };
      if (event.state === "online") {
        file = event.read;
        guest = authorize(JSON.parse(readFileSync(file, "utf8")).token, pilot.issuer, origin, "guest");
      } else if (event.state === "interrupted") interrupted++;
      else if (event.state === "metrics") metrics = event;
    }, input, async () => {}), /simulated network loss/);
    assert.equal(polls, 10);
    assert.equal(replies, 4);
    assert.equal(interrupted, 4);
    assert.equal(metrics?.discarded, 3);
    assert.equal(metrics?.replies, 1);
    assert.ok(!existsSync(file));
  });
