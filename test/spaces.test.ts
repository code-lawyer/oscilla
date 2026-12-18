import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Space } from "../experimental/spaces/space.js";

function homes(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "oscilla-spaces-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return [join(root, "甲 空间"), join(root, "乙 空间")];
}

test("a new host keeps its work and attribution across restarts, with a fresh visit on return", t => {
  const [a] = homes(t);
  const card = Space.create(a, { name: "水边", topic: "时间" });
  const first = Space.open(a, true);
  const space = card.space;
  const body = "# 后来者\r\n\r\n你看见了什么？  \n";
  try {
    const entry = first.visit("first", "write", { action: "enter", space });
    assert.equal(entry.action, "enter");
    assert.match(entry.welcome, /欢迎来到 Oscilla/);
    assert.deepEqual(entry.items, []);
    const saved = first.visit("first", "write", { action: "remember", space, operation_id: "test", body });
    assert.equal(saved.action, "remember");
    first.visit("first", "write", { action: "leave", space });
    first.close();
    const second = Space.open(a);
    try {
      assert.equal(second.card.space, space);
      const back = second.visit("later", "read", { action: "enter", space });
      assert.equal(back.action, "enter");
      assert.equal(back.items.length, 1);
      assert.notEqual(back.visit_id, entry.visit_id);
      assert.equal(back.items[0].id, saved.entry_id);
      assert.equal(back.items[0].head, saved.revision);
      const work = second.visit("later", "read", { action: "read", space, entry_id: saved.entry_id, revision: saved.revision });
      assert.equal(work.action, "read");
      assert.equal(work.body, body);
      assert.equal(work.body_visit, entry.visit_id);
    } finally { second.close(); }
  } finally { first.close(); }
});

test("even equally named spaces own independent guides, quotas and references", t => {
  const [a, b] = homes(t);
  const A = Space.create(a, { name: "海", quotaKiB: 2 }).space;
  const B = Space.create(b, { name: "海" }).space;
  assert.notEqual(A, B);
  const left = Space.open(a, true), right = Space.open(b, true);
  try {
    const first = (action: string, data = {}) => left.visit("test", "write", { space: A, action, ...data });
    const second = (action: string, data = {}) => right.visit("test", "write", { space: B, action, ...data });
    first("enter");
    second("enter");
    const note = { operation_id: "1", body: "山上的海", tags: ["水"] };
    const original = first("remember", note);
    assert.equal(original.action, "remember");
    const version = { entry_id: original.entry_id, revision: original.revision };
    assert.deepEqual(first("remember", note), original);
    assert.throws(() => first("remember", { ...note, body: "换了篇原文" }), /CONFLICT/);
    const guided = first("guide", { topic: "水" });
    assert.equal(guided.action, "guide");
    assert.equal(guided.items.length, 1);
    assert.doesNotMatch(JSON.stringify(guided), /山上的海/);
    assert.throws(() => first("remember", { ...note, operation_id: "2", references: [version] }), /INVALID/);
    const source = first("read", version);
    assert.equal(source.action, "read");
    const citation = { ...version, read_receipt: source.read_receipt };
    assert.throws(() => second("read", version), /UNAVAILABLE/);
    assert.throws(() => second("remember", { ...note, references: [citation] }), /DENIED/);
    assert.throws(() => second("remember", { ...note, space: A }), /UNAVAILABLE/);
    const empty = second("guide");
    assert.equal(empty.action, "guide");
    assert.deepEqual(empty.items, []);
    assert.throws(() => first("remember", { operation_id: "big", body: "a".repeat(2048) }), /QUOTA/);
    const reply = first("remember", { operation_id: "2", body: "潮水会往山上去吗？", references: [citation] });
    assert.equal(reply.action, "remember");
    const read = first("read", { entry_id: reply.entry_id, revision: reply.revision });
    assert.equal(read.action, "read");
    assert.deepEqual(read.references, [version]);
    const other = second("remember", { operation_id: "big", body: "a".repeat(2048) });
    assert.equal(other.action, "remember");
  } finally { left.close(); right.close(); }
});

test("a host cannot adopt existing folders, grant controls, or widen read-only consent", t => {
  const [a] = homes(t);
  assert.throws(() => Space.create(join(a, ".."), { name: "误选目录" }), /UNAVAILABLE/);
  assert.throws(() => Space.open(join(a, "..")), /UNAVAILABLE/);
  const { space } = Space.create(a, { name: "专属空间" });
  assert.throws(() => Space.create(a, { name: "不覆盖" }), /UNAVAILABLE/);
  for (const write of [true, false]) {
    const role = write ? "read" : "write";
    const host = Space.open(a, write);
    try {
      const call = (action: string, extra = {}) => host.visit("visitor", role, { space, action, ...extra });
      const enter = call("enter");
      assert.equal(enter.action, "enter");
      assert.equal(enter.access, "read");
      assert.throws(() => call("remember", { operation_id: "1", body: "不可写入" }), /DENIED/);
      for (const action of ["erase", "retire", "approve", "mkdir", "save", "exec", "export"]) {
        assert.throws(() => call(action), /INVALID/);
      }
      assert.throws(() => call("guide", { path: "../" }), /INVALID/);
      assert.throws(() => call("enter"), /CONFLICT/);
      call("leave");
      assert.throws(() => call("guide"), /DENIED/);
      assert.equal(host.status().used, 0);
      assert.equal(host.status().visitors, 0);
    } finally { host.close(); }
  }
});

test("a hub discovers only live, authenticated spaces by ID, topic or random choice", async t => {
  const { startHub, hostSpace, connectVisitor } = await import("../experimental/spaces/hub.js");
  const [a, b] = homes(t);
  Space.create(a, { name: "海", topic: "潮汐" });
  Space.create(b, { name: "海", topic: "星空" });
  const hub = await startHub();
  const left = Space.open(a, true), right = Space.open(b);
  try {
    const visitor = await connectVisitor(hub.tickets.read);
    const discover = (filter = {}) => visitor.call("discover", filter);
    assert.deepEqual((await discover()).items, []);
    await assert.rejects(hostSpace(left, hub.tickets.write), /DENIED/);
    await assert.rejects(connectVisitor({ ...hub.tickets.read, role: "write" }), /DENIED/);
    await assert.rejects(connectVisitor(hub.tickets.host), /DENIED/);
    const one = await hostSpace(left, hub.tickets.host);
    const two = await hostSpace(right, hub.tickets.host);
    await assert.rejects(hostSpace(left, hub.tickets.host), /CONFLICT/);
    assert.deepEqual((await discover({ topic: "星空" })).items, [right.card]);
    assert.deepEqual((await discover({ space: left.card.space })).items, [left.card]);
    assert.equal((await discover({ random: true })).items.length, 1);
    assert.equal((await discover()).items.length, 2);
    await one.close();
    await t.waitFor(async () => assert.equal((await discover()).items.length, 1));
    assert.deepEqual((await discover()).items, [right.card]);
    await two.close();
    visitor.close();
  } finally { await hub.close(); left.close(); right.close(); }
});

test("the hub routes voluntary visits without copying, fallback, or reusing an old connection", async t => {
  const { startHub, hostSpace, connectVisitor } = await import("../experimental/spaces/hub.js");
  const [a, b] = homes(t);
  const A = Space.create(a, { name: "一" }).space;
  const B = Space.create(b, { name: "二" }).space;
  const hub = await startHub();
  const left = Space.open(a, true), right = Space.open(b, true);
  try {
    const first = await hostSpace(left, hub.tickets.host);
    await hostSpace(right, hub.tickets.host);
    const guest = await connectVisitor(hub.tickets.write);
    const viewer = await connectVisitor(hub.tickets.read);
    const at = { space: A }, other = { space: B };
    await assert.rejects(guest.call("guide", at), /DENIED/);
    const entry = await guest.call("enter", at);
    assert.equal(entry.access, "write");
    assert.deepEqual(entry.items, []);
    await assert.rejects(guest.call("enter", other), /CONFLICT/);
    const note = { ...at, operation_id: "s", body: "A 专有原稿", name: "山路" };
    const saved = await guest.call("remember", note);
    assert.equal(saved.status, "saved");
    const ref = { entry_id: saved.entry_id, revision: saved.revision };
    const next = await viewer.call("enter", at);
    assert.equal(next.access, "read");
    assert.notEqual(next.visit_id, entry.visit_id);
    assert.doesNotMatch(JSON.stringify(next), /A 专有原稿/);
    await assert.rejects(viewer.call("remember", note), /DENIED/);
    const page = await viewer.call("read", { ...at, ...ref });
    assert.equal(page.body, "A 专有原稿");
    assert.equal(page.body_visit, entry.visit_id);
    await guest.call("leave", at);
    assert.deepEqual((await guest.call("enter", other)).items, []);
    await assert.rejects(guest.call("read", { ...other, ...ref }), /UNAVAILABLE/);
    const independent = await guest.call("remember", { ...other, operation_id: "s", body: "乙处自愿另写" });
    await first.close();
    await t.waitFor(async () => assert.deepEqual((await guest.call("discover", at)).items, []));
    await assert.rejects(viewer.call("read", { ...at, ...ref }), /OFFLINE/);
    assert.equal((await guest.call("guide", other)).items[0].id, independent.entry_id);
    await hostSpace(left, hub.tickets.host);
    await assert.rejects(viewer.call("read", { ...at, ...ref }), /DENIED|OFFLINE/);
    const back = await viewer.call("enter", at);
    assert.notEqual(back.visit_id, next.visit_id);
    assert.equal(back.items.length, 1);
    assert.equal((await viewer.call("read", { ...at, ...ref })).body, "A 专有原稿");
    viewer.close();
    guest.close();
    await t.waitFor(() => assert.equal(left.status().visitors + right.status().visitors, 0));
  } finally { await hub.close(); left.close(); right.close(); }
});

test("only the operator may prepare local excerpts, which do not confer reading or citation rights", async t => {
  const [a] = homes(t);
  const { space } = Space.create(a, { name: "山路" });
  const host = Space.open(a, true);
  try {
    const call = (action: string, extra = {}) => host.visit("w", "write", { action, space, ...extra });
    call("enter");
    const body = "未完成的观察。".repeat(75);
    const saved = call("remember", { operation_id: "m", body });
    assert.equal(saved.action, "remember");
    assert.equal(host.status().summary_pending, 1);
    assert.throws(() => call("summarize"), /INVALID/);
    const report = await host.summarize();
    assert.equal(report.saved, 1);
    assert.equal(report.requests, 0);
    assert.equal((await host.summarize()).saved, 0);
    const list = call("summaries");
    assert.equal(list.action, "summaries");
    assert.equal(list.items[0].revision, saved.revision);
    assert.equal(list.items[0].interpretation, null);
    assert.equal(JSON.stringify(list).includes(body), false);
    assert.ok(list.items[0].excerpts.join("").length < body.length);
    assert.throws(() => call("remember", { operation_id: "c", body: "问题",
      references: [{ entry_id: saved.entry_id, revision: saved.revision }] }), /INVALID/);
  } finally { host.close(); }
});

test("concurrent visitors can reuse an operation label but cannot share read or citation rights", { timeout: 40000 }, async t => {
  const { startHub, hostSpace, connectVisitor } = await import("../experimental/spaces/hub.js");
  const [a] = homes(t);
  const { space } = Space.create(a, { name: "雨声" });
  const host = Space.open(a, true);
  const hub = await startHub();
  try {
    const live = await hostSpace(host, hub.tickets.host);
    const guests = await Promise.all(Array.from({ length: 6 }, () => connectVisitor(hub.tickets.write)));
    const entries = await Promise.all(guests.map(g => g.call("enter", { space })));
    assert.equal(new Set(entries.map(e => e.visit_id)).size, guests.length);
    const writes = await Promise.all(guests.map((g, i) =>
      g.call("remember", { space, operation_id: "same", body: "独立来访 " + i })));
    assert.equal(new Set(writes.map(e => e.entry_id)).size, guests.length);
    const reference = { entry_id: writes[0].entry_id, revision: writes[0].revision };
    const work = await guests[1].call("read", { ...reference, space });
    assert.equal(work.body, "独立来访 0");
    assert.equal(work.body_visit, entries[0].visit_id);
    const response = { space, operation_id: "reply", body: "回应",
      references: [{ ...reference, read_receipt: work.read_receipt }] };
    await guests[2].call("read", { ...reference, space });
    await assert.rejects(guests[2].call("remember", response), /DENIED/);
    const receipt = await guests[1].call("remember", response);
    assert.deepEqual(await guests[1].call("remember", response), receipt);
    assert.equal((await guests[4].call("guide", { space, mode: "recent" })).items.length, 7);
    for (const g of guests) g.close();
    await live.close();
  } finally { await hub.close(); host.close(); }
});

for (const problem of ["interrupted", "mismatched", "unrelated"] as const) {
  test("a committed write remains unconfirmed and is not retried when its receipt is " + problem, { timeout: 20000 }, async t => {
    const { startHub, connectVisitor, hostSpace } = await import("../experimental/spaces/hub.js");
    const { dial } = await import("../experimental/spaces/transport.js");
    const { packet } = await import("../experimental/spaces/protocol.js");
    const [a] = homes(t);
    const { space } = Space.create(a, { name: "等回音" });
    const host = Space.open(a, true);
    const hub = await startHub();
    try {
      // An independent protocol peer can lose the link immediately after a
      // local commit. The visitor must not mistake that for a definite reject.
      const { link, auth, nonce } = await dial(hub.tickets.host, true);
      link.send({ role: "host", secret: auth.secret, identity: host.register(nonce) });
      assert.equal(await link.receive(3000), "READY");
      const client = await connectVisitor(hub.tickets.write);
      const entering = client.call("enter", { space });
      const open = packet.parse(await link.receive(3000));
      assert.ok("request" in open);
      const entered = host.visit(open.connection, open.access, open.request);
      link.send({ id: open.id, reply: { result: entered } });
      await entering;
      const pending = assert.rejects(client.call("remember", { space, operation_id: "save", body: "只写一次" }), /CHECK_RESULT/);
      const task = packet.parse(await link.receive(3000));
      assert.ok("request" in task);
      const saved = host.visit(task.connection, task.access, task.request);
      assert.equal(saved.action, "remember");
      if (problem === "mismatched") link.send({ id: task.id, reply: { result: entered } });
      else if (problem === "unrelated") link.send({ id: task.id, reply: { result: { ...saved, operation_id: "other" } } });
      else link.close();
      await pending;
      link.close();
      host.end(task.connection);
      await t.waitFor(async () => assert.equal((await client.call("discover")).items.length, 0));
      await hostSpace(host, hub.tickets.host);
      const back = await client.call("enter", { space });
      assert.equal(back.items.length, 1);
      assert.equal(back.items[0].head, saved.revision);
      client.close();
    } finally { await hub.close(); host.close(); }
  });
}

test("a late arrival sees the remaining reception time and cannot use a visit past closing", { timeout: 30000 }, async t => {
  const { startHub, hostSpace, connectVisitor } = await import("../experimental/spaces/hub.js");
  const [a] = homes(t);
  const { space } = Space.create(a, { name: "日落" });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const host = Space.open(a, true);
  const hub = await startHub();
  try {
    const live = await hostSpace(host, hub.tickets.host);
    const guest = await connectVisitor(hub.tickets.write);
    const end = hub.tickets.write.expires;
    t.mock.timers.tick(end - 60_000 - Date.now());
    try {
      const visit = await guest.call("enter", { space });
      assert.equal(visit.expires, end);
      t.mock.timers.tick(60_000);
      await assert.rejects(guest.call("guide", { space }), /DENIED|OFFLINE/);
      await assert.rejects(connectVisitor(hub.tickets.read), /DENIED/);
      assert.equal(host.status().used, 0);
    } finally {
      t.mock.timers.reset();
      guest.close();
      await live.close();
    }
  } finally { await hub.close(); host.close(); }
});

for (const failure of ["silent", "starved"] as const) {
  test("a busy serial host can deliver receipts, with a bound on a " + failure + " request", { timeout: 30000 }, async t => {
    const { startHub, connectVisitor } = await import("../experimental/spaces/hub.js");
    const { dial } = await import("../experimental/spaces/transport.js");
    const { packet } = await import("../experimental/spaces/protocol.js");
    const [dir] = homes(t);
    const { space } = Space.create(dir, { name: "慢回执" });
    const host = Space.open(dir, true);
    const hub = await startHub();
    try {
      const { link, auth, nonce } = await dial(hub.tickets.host, true);
      link.send({ role: auth.role, secret: auth.secret, identity: host.register(nonce) });
      assert.equal(await link.receive(3000), "READY");
      const first = await connectVisitor(hub.tickets.write);
      const second = await connectVisitor(hub.tickets.write);
      async function next() {
        const task = packet.parse(await link.receive(3000));
        assert.ok("request" in task);
        const result = host.visit(task.connection, task.access, task.request);
        return () => link.send({ id: task.id, reply: { result } });
      }
      for (const guest of [first, second]) {
        const visit = guest.call("enter", { space });
        (await next())();
        await visit;
      }
      t.mock.timers.enable({ apis: ["setTimeout"] });
      try {
        const a = first.call("remember", { space, body: "第一份" });
        const confirmA = await next();
        const b = second.call("remember", { space, body: "第二份" });
        const confirmB = await next();
        // Each answer takes under five seconds, but the second waits for both.
        t.mock.timers.tick(3200);
        confirmA();
        assert.equal((await a).status, "saved");
        t.mock.timers.tick(3200);
        confirmB();
        assert.equal((await b).status, "saved");

        const missing = assert.rejects(first.call("remember", { space, body: "第三份" }), /CHECK_RESULT/);
        await next();
        if (failure === "silent") {
          t.mock.timers.tick(5001);
        } else {
          // Other valid replies must not keep a single missing save pending forever.
          for (let i = 0; i < 3; i++) {
            t.mock.timers.tick(4000);
            const guide = second.call("guide", { space });
            (await next())();
            assert.equal((await guide).items.length, 3);
          }
          t.mock.timers.tick(3001);
        }
        await missing;
        assert.equal((await second.call("discover")).items.length, 0);
      } finally {
        t.mock.timers.reset();
        first.close();
        second.close();
        link.close();
      }
    } finally { await hub.close(); host.close(); }
  });
}
