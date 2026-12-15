import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Habitat, type HabitatOptions } from "../src/habitat/service.js";
import { identity, visit } from "./habitat-fixture.js";

function setup(t: TestContext, opts: Partial<HabitatOptions> = {}) {
  const h = new Habitat({ home: ":memory:", ...opts });
  t.after(() => h.close());
  const user = identity();
  const grant = visit(h, user);
  return { h, user, ...grant };
}

const ref = ({ entry_id, revision }: { entry_id: string; revision: string }) => ({ entry_id, revision });
const confirm = ({ ticket }: { ticket: string }) => ({ ticket, confirmed: true });
const extract = (h: Habitat, token: string, ...versions: Parameters<typeof ref>[0][]) =>
  h.runSummaries(token, confirm(h.previewSummaries(token, { method: "extract", versions: versions.map(ref) })));

function answer(res: ServerResponse, content: string, finish_reason = "stop") {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ usage: { prompt_tokens: 52, completion_tokens: 11 },
    choices: [{ finish_reason, message: { content, reasoning_content: "PRIVATE-THOUGHT" } }] }));
}

async function modelFixture(t: TestContext, respond: (n: number, res: ServerResponse) => void) {
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, undefined);
    respond(calls.push(raw), res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return { calls, port: addr.port, summaryModel: { port: addr.port, name: "test-model" } };
}

for (const change of ["stop", "disconnect", "edit", "erase", "revoke", "expire", "retire"] as const) {
  test("no partial result or later send after " + change, { timeout: 5000 }, async t => {
    let now = Date.now();
    const held = Promise.withResolvers<ServerResponse>();
    const { calls, summaryModel } = await modelFixture(t, (n, res) =>
      n === 2 ? held.resolve(res) : answer(res, "临时解释"));
    const { h, user, token, space } = setup(t, { summaryModel, now: () => now });
    const other = visit(h, user).token;
    const refs = [1, 2, 3].map(i => ref(h.remember(token, { operation_id: "s" + i, body: "原文" + i })));
    const plan = h.previewSummaries(token, { method: "model", versions: refs });
    const disconnect = new AbortController();
    const pending = h.runSummaries(token, confirm(plan), disconnect.signal);
    const response = await held.promise;
    assert.equal(h.listSummaries(token, {}).items.length, 0);
    assert.equal(h.summaryQueue(other, {}).active, null);
    const target = { batch_id: plan.batch_id };
    assert.deepEqual(h.status(token).summary_active, { ...target, completed: 1, total: 3 });
    await assert.rejects(h.runSummaries(token, confirm(plan)), /BUSY/);
    assert.throws(() => h.stopSummaries(h.delegate(token, "write", 1).token, target), /DENIED/);
    assert.equal(h.stopSummaries(other, target).stopped, false);
    const { entry_id, revision } = refs[0];
    switch (change) {
      case "stop": assert.equal(h.stopSummaries(token, target).stopped, true); break;
      case "disconnect": disconnect.abort(); break;
      case "edit": h.save(token, { operation_id: "rev", entry_id, expected_revision: revision, body: "改写" }); break;
      case "erase": h.erase(token, { id: entry_id, head: revision }); break;
      case "revoke": h.revoke(token); break;
      case "expire": now += 601_000; answer(response, "迟到的回答"); break;
      case "retire": h.retire(token, { space }); break;
    }
    await assert.rejects(pending, change === "stop" || change === "disconnect" ? /STOPPED/
      : change === "edit" || change === "erase" ? /CONFLICT/ : /DENIED/);
    assert.equal(calls.length, 2);
    if (change === "retire") {
      assert.throws(() => visit(h, user, space), /UNAVAILABLE|DENIED/);
      return;
    }
    const again = visit(h, user, space).token;
    assert.equal(h.status(again).summary_active, null);
    assert.deepEqual(h.listSummaries(again, {}).items, []);
    await assert.rejects(h.runSummaries(token, confirm(plan)), /DENIED/);
    await extract(h, again, ...h.summaryQueue(again, {}).items);
    assert.equal(h.summaryQueue(again, {}).pending, 0);
  });
}

test("a stop arriving before run cancels only that approval and a delayed stop cannot cancel a later batch", async t => {
  const held = Promise.withResolvers<ServerResponse>();
  const { calls, summaryModel } = await modelFixture(t, (_, res) => held.resolve(res));
  const { h, token } = setup(t, { summaryModel });
  const first = ref(h.remember(token, { operation_id: "a", body: "甲" }));
  const preview = () => h.previewSummaries(token, { method: "model", versions: [first] });
  const old = preview();
  assert.equal(h.stopSummaries(token, { batch_id: old.batch_id }).stopped, true);
  await assert.rejects(h.runSummaries(token, confirm(old)), /DENIED/);
  assert.equal(calls.length, 0);
  const next = preview();
  assert.notEqual(next.batch_id, old.batch_id);
  assert.notEqual(next.batch_id, next.ticket);
  const pending = h.runSummaries(token, confirm(next));
  const response = await held.promise;
  assert.equal(h.stopSummaries(token, { batch_id: old.batch_id }).stopped, false);
  assert.equal(h.summaryQueue(token, {}).active?.batch_id, next.batch_id);
  answer(response, "后来一批");
  assert.equal((await pending).saved, 1);
});

test("a malformed or over-budget answer never becomes a card, retries need fresh approval", async t => {
  const { calls, summaryModel } = await modelFixture(t, (n, res) => {
    if (n === 1) return answer(res, "截断", "length");
    if (n === 2) return answer(res, "太".repeat(241));
    if (n === 3) return answer(res, "<think>过程</think>正文");
    if (n === 4) return answer(res, "  ");
    if (n === 5) { res.writeHead(307, { Location: "/redirected" }); res.end(); return; }
    if (n === 6) return answer(res, "x".repeat(70 * 1024));
    const message = n === 7 ? { content: "文本", tool_calls: [{ name: "invalid" }] } :
      { content: n === 9 ? "我怀疑钟声与涨潮有关。" : "短提要" };
    res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }],
      ...(n === 8 ? { usage: { prompt_tokens: 8, completion_tokens: 385 } } : {}) }));
  });
  const { h, token } = setup(t, { summaryModel });
  const work = ref(h.remember(token, { operation_id: "a", body: "第二天的笔记" }));
  const choice = { method: "model", versions: [work] };
  const prepare = () => confirm(h.previewSummaries(token, choice));
  for (const code of ["INVALID", "INVALID", "INVALID", "INVALID", "OFFLINE", "LIMIT", "INVALID", "INVALID", "INVALID"]) {
    const ticket = prepare();
    await assert.rejects(h.runSummaries(token, ticket), { message: code });
    assert.equal(h.summaryQueue(token, {}).pending, 1);
    await assert.rejects(h.runSummaries(token, ticket), /DENIED/);
  }
  const receipt = await h.runSummaries(token, prepare());
  assert.equal(receipt.input_tokens, null);
  assert.equal(receipt.output_tokens, null);
  assert.equal(calls.length, 10);
  assert.equal(h.listSummaries(token, {}).items[0].interpretation, "短提要");
});

test("unavailable sources, endpoint overrides and insufficient storage stop before the model sees text", async t => {
  const { calls, summaryModel } = await modelFixture(t, (_, res) => answer(res, "不应读取"));
  const { h, token } = setup(t, { summaryModel, quota: 1900 });
  const a = ref(h.remember(token, { operation_id: "a", body: "第一篇" }));
  const choice = { method: "model", versions: [a] };
  assert.throws(() => h.previewSummaries(token, { ...choice, port: 1234 }), /INVALID/);
  await assert.rejects(h.runSummaries(token, confirm(h.previewSummaries(token, choice))), /QUOTA/);
  assert.throws(() => new Habitat({ home: ":memory:", summaryModel, ocean: "http://127.0.0.1:" + summaryModel.port }), /INVALID/);
  const fresh = setup(t, { summaryModel });
  const b = ref(fresh.h.remember(fresh.token, { operation_id: "b", body: "B" }));
  const ticket = fresh.h.previewSummaries(fresh.token, { method: "model", versions: [b] });
  fresh.h.erase(fresh.token, { id: b.entry_id, head: b.revision });
  await assert.rejects(fresh.h.runSummaries(fresh.token, confirm(ticket)), /UNAVAILABLE/);
  assert.equal(calls.length, 0);
});

test("model processing needs one approval, transmits one allowed body at a time, and retains contrary views", async t => {
  const { calls, port, summaryModel } = await modelFixture(t, (n, res) => answer(res, n === 1 ? "支持潮汐说。" : "质疑潮汐说。"));
  const { h, token } = setup(t, { summaryModel });
  const a = h.remember(token, { operation_id: "a", name: "PRIVATE-TITLE", body: "FIRST-SOURCE", tags: ["PRIVATE-TAG"] });
  const mark = h.assess(token, { operation_id: "check", entry_id: a.entry_id, expected_revision: a.revision,
    state: "disputed", note: "PRIVATE-NOTE" });
  const writer = h.delegate(token, "write", 1).token;
  h.suggest(writer, { operation_id: "s", entry_id: a.entry_id, expected_revision: mark.revision, plan: "PRIVATE-PLAN" });
  const b = h.remember(token, { operation_id: "b", body: "SECOND-SOURCE" });
  h.remember(token, { operation_id: "c", body: "NEVER-SELECTED" });
  const choose = () => h.previewSummaries(token, { method: "model", versions: [ref(mark), ref(b)] });
  const before = h.exportSpace(token);
  const plan = choose();
  assert.equal(plan.max_requests, 2);
  assert.equal(plan.max_output_tokens, 768);
  assert.equal(plan.endpoint, "http://127.0.0.1:" + port);
  assert.equal(plan.processor, "test-model");
  assert.equal(calls.length, 0);
  const receipt = await h.runSummaries(token, confirm(plan));
  assert.equal(receipt.saved, 2);
  assert.equal(receipt.requests, 2);
  assert.equal(receipt.input_tokens, 104);
  assert.equal(receipt.output_tokens, 22);
  assert.ok(receipt.charge <= plan.max_charge);
  assert.equal(calls.length, 2);
  assert.equal(calls.reduce((sum, row) => sum + Buffer.byteLength(row), 0), plan.request_bytes);
  assert.doesNotMatch(calls.join(""), /PRIVATE-|NEVER-SELECTED|stay_|entry_|visit_|op_|"tools"|v_[\w-]{24}/);
  assert.match(calls[0], /FIRST-SOURCE/);
  assert.match(calls[0], /disputed/);
  assert.doesNotMatch(calls[0], /SECOND-SOURCE/);
  assert.doesNotMatch(calls[1], /FIRST-SOURCE|支持潮汐说/);
  const cards = h.listSummaries(writer, {});
  assert.deepEqual(cards.items.map(card => card.interpretation), ["质疑潮汐说。", "支持潮汐说。"]);
  assert.doesNotMatch(JSON.stringify(cards), /PRIVATE-THOUGHT|test-model|PRIVATE-PLAN|PRIVATE-NOTE/);
  assert.deepEqual(h.exportSpace(token), before);
  assert.throws(choose, /CONFLICT/);
  assert.equal(calls.length, 2);
});

test("restore replays withdrawals and invalidations, keeps valid summaries and never revives a preview", async t => {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-summary-"));
  const home = join(dir, "private"), main = join(home, "habitat.sqlite"), backup = join(dir, "snapshot.sqlite");
  let h = new Habitat({ home });
  t.after(() => { h.close(); rmSync(dir, { force: true, recursive: true }); });
  const user = identity();
  let { token, space } = visit(h, user);
  const docs = Array.from({ length: 4 }, (_, i) => h.remember(token, { operation_id: "d" + i, body: "正文" + i }));
  const [keep, withdraw, edit, erase] = docs;
  const { charge } = await extract(h, token, ...docs);
  const fresh = h.remember(token, { operation_id: "new", body: "下一批" });
  const pending = h.previewSummaries(token, { method: "extract", versions: [ref(fresh)] });
  const before = h.listSummaries(token, {});
  h.close();
  copyFileSync(main, backup);
  h = new Habitat({ home });
  token = visit(h, user, space).token;
  await assert.rejects(h.runSummaries(token, confirm(pending)), /DENIED/);
  assert.deepEqual(h.listSummaries(token, {}), before);
  const card = before.items.find(card => card.entry_id === withdraw.entry_id)!;
  h.withdrawSummary(token, { ...ref(card), id: card.id });
  h.save(token, { operation_id: "change", entry_id: edit.entry_id, expected_revision: edit.revision, body: "修订" });
  h.erase(token, { id: erase.entry_id, head: erase.revision });
  h.close();
  copyFileSync(backup, main);
  h = new Habitat({ home });
  token = visit(h, user, space).token;
  const restored = h.listSummaries(token, {});
  assert.deepEqual(restored.items.map(ref), [ref(keep)]);
  assert.equal(h.summaryQueue(token, {}).pending, 3);
  assert.throws(() => h.read(token, ref(erase)), /UNAVAILABLE/);
  const used = h.status(token).used;
  h.withdrawSummary(token, { ...ref(keep), id: restored.items[0].id });
  assert.equal(h.status(token).used, used - charge / 4);
  await extract(h, token, withdraw);
  assert.notEqual(h.listSummaries(token, {}).items[0].id, card.id);
});

test("summary quota and source conflicts roll back the whole batch, including deletion records", async t => {
  const { h, token } = setup(t, { quota: 2048 });
  const first = h.remember(token, { operation_id: "1", body: "甲" });
  const second = h.remember(token, { operation_id: "2", body: "乙" });
  const before = h.status(token);
  await assert.rejects(extract(h, token, first, second), /QUOTA/);
  assert.deepEqual(h.status(token), before);
  const stale = h.previewSummaries(token, { method: "extract", versions: [ref(first), ref(second)] });
  h.erase(token, { id: second.entry_id, head: second.revision });
  await assert.rejects(h.runSummaries(token, confirm(stale)), /UNAVAILABLE|CONFLICT/);
  assert.deepEqual(h.listSummaries(token, {}).items, []);
  await extract(h, token, first);
  const active = h.listSummaries(token, {});
  const used = h.status(token).used;
  assert.throws(() => h.save(token, { operation_id: "huge", entry_id: first.entry_id,
    expected_revision: first.revision, body: "大".repeat(1666) }), /QUOTA/);
  assert.deepEqual(h.listSummaries(token, {}), active);
  assert.equal(h.status(token).used, used);
});

test("edits, assessments, erasure and explicit withdrawal invalidate only affected summaries and release quota", async t => {
  const { h, token, user } = setup(t);
  const a = h.remember(token, { operation_id: "a", body: "第一篇" });
  const b = h.remember(token, { operation_id: "b", body: "第二篇" });
  const c = h.remember(token, { operation_id: "c", body: "第三篇" });
  const d = h.remember(token, { operation_id: "d", body: "第四篇" });
  const before = h.status(token).used;
  const { charge } = await extract(h, token, a, b, c, d);
  const ready = () => h.listSummaries(token, {}).items;
  const firstCard = ready().find(card => card.entry_id === a.entry_id)!;
  const target = { id: firstCard.id, ...ref(a) };
  assert.throws(() => h.withdrawSummary(h.delegate(token, "write", 1).token, target), /DENIED/);
  assert.throws(() => h.withdrawSummary(visit(h, user).token, target), /UNAVAILABLE/);
  h.withdrawSummary(token, target);
  assert.equal(h.status(token).used, before + 3 * charge / 4);
  assert.equal(h.read(token, ref(a)).body, "第一篇");
  await extract(h, token, a);
  assert.throws(() => h.withdrawSummary(token, target), /CONFLICT/);
  h.save(token, { operation_id: "edit", entry_id: b.entry_id, expected_revision: b.revision, body: "已改" });
  h.assess(token, { operation_id: "check", entry_id: c.entry_id, expected_revision: c.revision, state: "fiction" });
  h.erase(token, { id: d.entry_id, head: d.revision });
  assert.deepEqual(ready().map(ref), [ref(a)]);
  assert.equal(h.summaryQueue(token, {}).pending, 2);
  const used = h.status(token).used;
  h.withdrawSummary(token, { ...target, id: ready()[0].id });
  assert.equal(h.status(token).used, used - charge / 4);
  assert.equal(h.summaryQueue(token, {}).pending, 3);
  await extract(h, token, ...h.summaryQueue(token, {}).items);
  assert.deepEqual(ready().map(c => c.excerpts[0]), ["第三篇", "已改", "第一篇"]);
  assert.equal(ready()[0].state, "fiction");
  assert.equal(h.review(token).pending.length, 0);
});

test("one confirmation publishes only to the private summary shelf, keeping opposite sources separate", async t => {
  let now = Date.now();
  const { h, user, token, space } = setup(t, { now: () => now });
  const sameOwner = visit(h, user, space).token;
  const other = visit(h, user).token;
  const agent = h.delegate(token, "write", 5).token;
  const a = h.remember(token, { operation_id: "a", body: "潮汐是钟声的原因。", tags: ["海"] });
  const b = h.remember(token, { operation_id: "b", body: "潮汐与钟声无关。" + "🌊".repeat(300) + "也许来自回声。" });
  const versions = [ref(a), ref(b)];
  const choose = () => h.previewSummaries(token, { method: "extract", versions });
  const before = h.exportSpace(token), used = h.status(token).used;
  const old = choose();
  const plan = choose();
  await assert.rejects(h.runSummaries(token, confirm(old)), /DENIED/);
  await assert.rejects(h.runSummaries(agent, confirm(plan)), /DENIED/);
  await assert.rejects(h.runSummaries(sameOwner, confirm(plan)), /DENIED/);
  await assert.rejects(h.runSummaries(token, { ...confirm(plan), confirmed: false }), /INVALID/);
  now += 180_001;
  await assert.rejects(h.runSummaries(token, confirm(plan)), /DENIED/);
  const fresh = choose();
  const done = await h.runSummaries(token, confirm(fresh));
  assert.equal(done.saved, 2);
  assert.equal(done.requests, 0);
  await assert.rejects(h.runSummaries(token, confirm(fresh)), /DENIED/);
  assert.throws(choose, /CONFLICT/);
  assert.equal(h.summaryQueue(token, {}).pending, 0);
  assert.equal(h.summaryQueue(token, {}).ready, 2);
  assert.equal(h.status(token).used, used + done.charge);
  assert.ok(done.charge > 0);
  assert.equal(h.listSummaries(other, {}).items.length, 0);
  const cards = h.listSummaries(agent, {}).items;
  assert.deepEqual(cards.map(ref), versions.toReversed());
  assert.equal(cards[1].excerpts[0], "潮汐是钟声的原因。");
  assert.ok(cards[0].excerpts[0].startsWith("潮汐与钟声无关。"));
  assert.ok(cards[0].excerpts.at(-1)?.endsWith("也许来自回声。"));
  assert.ok(cards[0].excerpts.join("").length < 320);
  assert.equal(cards[0].interpretation, null);
  assert.ok(!JSON.stringify(cards).includes("summary_"));
  assert.deepEqual(h.listSummaries(token, { topic: "海" }).items.map(ref), [ref(a)]);
  assert.deepEqual(h.exportSpace(token), before);
  assert.throws(() => h.remember(agent, { operation_id: "new", body: "不可引用", references: [ref(a)] }), /DENIED/);
});

test("a preview is scoped and bounded, contains exact costs and grants no read or write by itself", t => {
  const { h, user, token } = setup(t);
  const writer = h.delegate(token, "write", 1).token;
  const a = h.remember(token, { operation_id: "a", name: "甲", body: "仅正文" });
  const b = h.remember(token, { operation_id: "b", body: "B" });
  const remote = h.remember(visit(h, user).token, { operation_id: "c", body: "私人" });
  const big = [1, 2].map(n => h.remember(token, { operation_id: "big" + n, body: "z".repeat(12289) }));
  const input = { method: "extract", versions: [ref(a), ref(b)] };
  const before = h.exportSpace(token);
  assert.throws(() => h.previewSummaries(writer, input), /DENIED/);
  for (const versions of [[], [ref(a), ref(a)], Array(5).fill(ref(a))]) {
    assert.throws(() => h.previewSummaries(token, { ...input, versions }), /INVALID/);
  }
  assert.throws(() => h.previewSummaries(token, { ...input, versions: [ref(remote)] }), /UNAVAILABLE/);
  assert.throws(() => h.previewSummaries(token, { ...input, versions: big.map(ref) }), /LIMIT/);
  assert.throws(() => h.previewSummaries(token, { ...input, method: "model" }), /OFFLINE/);
  const plan = h.previewSummaries(token, input);
  assert.equal(plan.method, "extract");
  assert.deepEqual(plan.items.map(ref), input.versions);
  assert.equal(plan.body_bytes, 10);
  assert.equal(plan.max_requests, 0);
  assert.equal(plan.max_output_tokens, 0);
  assert.doesNotMatch(JSON.stringify(plan), /仅正文|私人/);
  assert.deepEqual(h.exportSpace(token), before);
  assert.throws(() => h.remember(token, { body: "不能据此引用", operation_id: "new", references: [ref(a)] }), /DENIED/);
  h.save(token, { operation_id: "edit", entry_id: a.entry_id, expected_revision: a.revision, body: "变化" });
  assert.throws(() => h.previewSummaries(token, input), /CONFLICT/);
});

test("the controller sees a bounded change queue, coalesced by current version and filtered by scope", t => {
  const { h, token, user } = setup(t);
  const other = visit(h, user).token;
  h.remember(other, { operation_id: "else", name: "别处", body: "不在本空间" });
  const writer = h.delegate(token, "write", 1).token;
  assert.throws(() => h.summaryQueue(writer, {}), /DENIED/);
  assert.equal(h.summaryQueue(token, {}).pending, 0);
  const entries = Array.from({ length: 19 }, (_, i) => h.remember(token, {
    name: "草稿" + i, operation_id: "n" + i, body: "仅正文" + i, tags: i % 2 ? ["甲"] : ["甲乙"],
  }));
  const updated = h.save(token, { entry_id: entries[0].entry_id, operation_id: "rev",
    expected_revision: entries[0].revision, body: "仅正文改版" });
  const first = h.summaryQueue(token, {});
  assert.equal(first.pending, 19);
  assert.equal(first.due, false);
  assert.equal(first.items.length, 8);
  assert.equal(first.items[0].revision, entries[1].revision);
  assert.doesNotMatch(JSON.stringify(first), /仅正文|别处|甲乙/);
  assert.equal(h.summaryQueue(token, { topic: "甲" }).pending, 9);
  assert.throws(() => h.summaryQueue(token, { topic: "甲", cursor: first.next }), /INVALID/);
  assert.throws(() => h.summaryQueue(other, { cursor: first.next }), /INVALID/);
  const second = h.summaryQueue(token, { cursor: first.next });
  const third = h.summaryQueue(token, { cursor: second.next });
  assert.equal(third.items.at(-1)?.revision, updated.revision);
  assert.equal(third.next, null);
  h.remember(token, { operation_id: "last", body: "第二十篇" });
  assert.equal(h.summaryQueue(token, {}).due, true);
  assert.equal(h.status(token).summary_pending, 20);
  assert.equal(h.exportSpace(token).versions.length, 21);
});

test("newly prepared older works are easy to find and paged cards remain scoped", async t => {
  const { h, token } = setup(t);
  const docs = Array.from({ length: 10 }, (_, i) => h.remember(token, {
    body: "手稿" + i, tags: ["潮汐"], operation_id: "n" + i,
  }));
  await extract(h, token, ...docs.slice(6));
  await extract(h, token, ...docs.slice(2, 6));
  await extract(h, token, ...docs.slice(0, 2));
  const reader = h.delegate(token, "read", 2).token;
  const page = h.listSummaries(reader, {});
  assert.equal(page.items.length, 8);
  assert.equal(page.items[0].revision, docs[1].revision);
  const cursor = page.next!;
  assert.throws(() => h.listSummaries(reader, { topic: "潮汐", cursor }), /INVALID/);
  assert.throws(() => h.listSummaries(token, { cursor }), /INVALID/);
  assert.throws(() => h.summaryQueue(token, { cursor: h.listSummaries(token, {}).next }), /INVALID/);
  const last = h.listSummaries(reader, { cursor });
  assert.equal(last.next, null);
  assert.equal(new Set([...page.items, ...last.items].map(item => item.entry_id)).size, 10);
  h.revoke(reader);
  assert.throws(() => h.listSummaries(reader, {}), /DENIED/);
});

test("fixed-size excerpts include a middle sample without scoring text or splitting Unicode characters", async t => {
  const { h, token } = setup(t);
  const correction = "先前关于浮标损坏的说法已撤回。";
  const bodies = ["🌊".repeat(128), "🌊".repeat(129), "🌊".repeat(130),
    "前".repeat(950) + correction + "后".repeat(950)];
  const versions = bodies.map((body, i) => ref(h.remember(token, { operation_id: "sample-" + i, body })));
  const plan = h.previewSummaries(token, { method: "extract", versions });
  assert.deepEqual(plan.items.map(item => item.full_excerpt), [true, false, false, false]);
  await h.runSummaries(token, confirm(plan));
  const cards = h.listSummaries(token, {}).items.toReversed();
  for (const [n, card] of cards.entries()) {
    assert.equal(Array.from(card.excerpts.join("")).length, 128);
    assert.equal(card.excerpts.length, [1, 2, 3, 3][n]);
    assert.ok(card.excerpts.every(part => part && bodies[n].includes(part) && !/\p{Cs}/u.test(part)));
  }
  assert.ok(cards[3].excerpts[1].includes(correction));
});

test("two services sharing a database cannot send overlapping batches for the same space", { timeout: 18000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-two-services-"));
  const home = join(dir, "private");
  const held = Promise.withResolvers<ServerResponse>();
  const { calls, summaryModel } = await modelFixture(t, (n, res) =>
    n === 1 ? held.resolve(res) : answer(res, "作者观察到了另一片水域。"));
  const first = new Habitat({ home, summaryModel });
  const second = new Habitat({ home, summaryModel });
  const user = identity();
  const a = visit(first, user);
  const b = visit(second, user, a.space);
  const one = ref(first.remember(a.token, { operation_id: "one", body: "海" }));
  const two = ref(second.remember(b.token, { operation_id: "two", body: "河" }));
  const begin = (h: Habitat, token: string, item: typeof one) =>
    h.runSummaries(token, confirm(h.previewSummaries(token, { method: "model", versions: [item] })));
  const running = begin(first, a.token, one);
  try {
    const pending = await held.promise;
    try {
      await assert.rejects(begin(second, b.token, two), /BUSY/);
      await assert.rejects(extract(second, b.token, two), /BUSY/);
      assert.equal(calls.length, 1);
    } finally { answer(pending, "作者观察到了起伏。"); }
    assert.equal((await running).saved, 1);
    assert.equal((await begin(second, b.token, two)).saved, 1);
    assert.equal(calls.length, 2);
  } finally {
    await running.catch(() => {});
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a late summary result cannot commit or release the next service's lease", { timeout: 18000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-summary-ttl-"));
  const home = join(dir, "private");
  let now = Date.now();
  const stale = Promise.withResolvers<ServerResponse>();
  const current = Promise.withResolvers<ServerResponse>();
  const { calls, summaryModel } = await modelFixture(t, (n, res) => (n === 1 ? stale : current).resolve(res));
  const opts = { home, summaryModel, now: () => now };
  const first = new Habitat(opts), second = new Habitat(opts);
  const user = identity();
  const a = visit(first, user);
  const b = visit(second, user, a.space);
  const note = ref(first.remember(a.token, { operation_id: "ttl", body: "待整理的潮水" }));
  const begin = (h: Habitat, token: string) =>
    h.runSummaries(token, confirm(h.previewSummaries(token, { method: "model", versions: [note] })));
  const old = begin(first, a.token);
  let newer: Promise<unknown> | undefined;
  try {
    const one = await stale.promise;
    now += 91_000;
    newer = begin(second, b.token);
    const two = await current.promise;
    answer(one, "作者的过期答复。");
    await assert.rejects(old, /STOPPED/);
    await assert.rejects(extract(first, a.token, note), /BUSY/);
    assert.equal(first.listSummaries(a.token, {}).items.length, 0);
    answer(two, "作者的有效答复。");
    await newer;
    assert.equal(calls.length, 2);
    assert.equal(first.listSummaries(a.token, {}).items.length, 1);
  } finally {
    first.close();
    second.close();
    await Promise.allSettled([old, newer]);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
