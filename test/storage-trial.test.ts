import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { test } from "node:test";
import { TrialDevice } from "../experimental/storage/device.js";
import { startRelay } from "../experimental/storage/relay.js";
import { host, identity, open, path, response } from "../experimental/storage/wire.js";

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "experimental/storage/trial.ts", ...args],
    { encoding: "utf8", timeout: 20_000, windowsHide: true });
}

test("the volunteer trial defaults to off and accepts no remote address, file or implicit consent", () => {
  const off = cli();
  assert.equal(off.status, 0, off.stderr);
  assert.equal(JSON.parse(off.stdout).state, "off");
  for (const args of [["--accept", "--file", "any"], ["--accept", "--host", "elsewhere"]]) {
    const refused = cli(...args);
    assert.equal(refused.status, 2);
    assert.equal(JSON.parse(refused.stdout).state, "off");
  }
});

test("an invited device keeps one bounded replica until exit and the relay counts it only after readback", async t => {
  const device = new TrialDevice();
  const relay = await startRelay(device.publicKey);
  t.after(async () => { await device.leave(); await relay.close(); });
  assert.equal(relay.status().confirmed, 0);
  assert.equal(relay.status().sourceAvailable, true);
  assert.equal(device.storedBytes, 0);
  await device.accept(relay.invite);
  const onDisk = device.localCopy!;
  const raw = JSON.parse(readFileSync(onDisk, "utf8"));
  assert.equal(raw.trace, relay.invite.trace);
  assert.deepEqual(Object.keys(raw).sort(), ["kind", "origin", "text", "trace"]);
  assert.ok(device.storedBytes > 0 && device.storedBytes <= 2048);
  assert.equal(relay.status().phase, "stored");
  assert.equal(relay.status().confirmed, 0);
  await device.readBack();
  assert.equal(relay.status().confirmed, 1);
  assert.equal(relay.status().phase, "verified");
  assert.deepEqual(await device.leave(), { cleaned: true, revoked: true });
  assert.equal(existsSync(dirname(onDisk)), false);
  assert.equal(relay.status().confirmed, 0);
  assert.equal(relay.status().phase, "revoked");
  assert.equal(device.storedBytes, 0);
  assert.equal(relay.status().sourceAvailable, true);
  await assert.rejects(device.accept(relay.invite));
});

test("the opt-in command uses two local processes, reports verified withdrawal and discloses no content or keys", () => {
  const run = cli("--accept");
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.ok(result.bytes > 0 && result.bytes <= 2048);
  assert.deepEqual(result, { state: "finished", processes: 2, host: "127.0.0.1", bytes: result.bytes,
    confirmedAfterStore: 0, confirmedAfterRead: 1, confirmedAfterExit: 0, cleaned: true, revoked: true, sourceAvailable: true });
  assert.doesNotMatch(run.stdout + run.stderr, /合成的公开痕迹|oscilla-public-copy-|[A-Za-z0-9_-]{59}/);
});

test("wrong device, expired or oversized invitation and insufficient allowance never claim the object", async t => {
  const device = new TrialDevice(1);
  const relay = await startRelay(device.publicKey);
  t.after(async () => { await device.leave(); await relay.close(); });
  await assert.rejects(new TrialDevice().accept(relay.invite), /DENIED/);
  await assert.rejects(device.accept({ ...relay.invite, expires: Date.now() - 1 }), /EXPIRED/);
  await assert.rejects(device.accept({ ...relay.invite, bytes: 2049 }));
  await assert.rejects(device.accept({ ...relay.invite, localPath: "extra" } as typeof relay.invite));
  await assert.rejects(device.accept(relay.invite), /QUOTA/);
  assert.equal(relay.status().phase, "invited");
  assert.equal(device.localCopy, undefined);
});

test("a changed approved hash or an unpinned relay key cannot cause a write", async t => {
  for (const change of [{ hash: "0".repeat(64) }, { relay: identity().publicKey }]) {
    const device = new TrialDevice();
    const relay = await startRelay(device.publicKey);
    t.after(async () => { await device.leave(); await relay.close(); });
    await assert.rejects(device.accept({ ...relay.invite, ...change }), /INTEGRITY|DENIED/);
    assert.equal(device.localCopy, undefined);
    assert.equal(relay.status().confirmed, 0);
  }
});

test("a local disk reserve is checked before asking for content and again immediately before writing", async t => {
  for (const lowAt of [1, 2]) {
    const device = new TrialDevice();
    const relay = await startRelay(device.publicKey);
    t.after(async () => { await device.leave(); await relay.close(); });
    let round = 0;
    const disk = t.mock.method(fs, "statfsSync", () => ({ bavail: ++round === lowAt ? 1 : 100_000, bsize: 4096 }));
    try {
      await assert.rejects(device.accept(relay.invite), /QUOTA/);
      assert.equal(device.localCopy, undefined);
      assert.equal(relay.status().phase, lowAt === 1 ? "invited" : "revoked");
      assert.equal(round, lowAt);
    } finally { disk.mock.restore(); }
  }
});

test("changed bytes of the same length never count as a verified replica, and the authority stays intact", async t => {
  const device = new TrialDevice();
  const relay = await startRelay(device.publicKey);
  t.after(async () => { await device.leave(); await relay.close(); });
  await device.accept(relay.invite);
  const name = device.localCopy!;
  const data = readFileSync(name);
  data[0] ^= 1;
  writeFileSync(name, data);
  await assert.rejects(device.readBack(), /INTEGRITY/);
  assert.equal(existsSync(dirname(name)), false);
  assert.deepEqual(relay.status(), { phase: "revoked", confirmed: 0, sourceAvailable: true });
});

test("expiry and remote cancellation stop readback and clean the local copy without claiming a new exit receipt", async t => {
  for (const reason of ["expiry", "revoked"]) {
    let time = Date.now();
    const device = new TrialDevice(2048, () => time);
    const relay = await startRelay(device.publicKey, () => time);
    t.after(async () => { await device.leave(); await relay.close(); });
    await device.accept(relay.invite);
    if (reason === "expiry") time = relay.invite.expires;
    else relay.revoke();
    await assert.rejects(device.readBack(), /EXPIRED|DENIED/);
    assert.deepEqual(await device.leave(), { cleaned: true, revoked: false });
    assert.equal(relay.status().confirmed, 0);
    assert.equal(device.storedBytes, 0);
  }
});

test("an offline device can exit immediately, even after a successful readback", async t => {
  const device = new TrialDevice();
  const relay = await startRelay(device.publicKey);
  t.after(() => device.leave().then(() => {}));
  await device.accept(relay.invite);
  await device.readBack();
  const name = device.localCopy!;
  await relay.close();
  const leaving = device.leave();
  assert.equal(device.leave(), leaving);
  await Promise.resolve();
  assert.equal(existsSync(dirname(name)), false);
  assert.deepEqual(await leaving, { cleaned: true, revoked: false });
  await assert.rejects(device.readBack(), /CLOSED/);
});

test("the loopback relay enforces invitation, task order and one-time claims", async t => {
  const key = identity(), other = identity();
  const relay = await startRelay(key.publicKey);
  t.after(() => relay.close());
  const { lease, port } = relay.invite;
  const packet = (task: unknown, nonce = randomUUID(), sender = key) => sender.seal({ lease, nonce, task });
  const post = (body: string) => fetch("http://" + host + ":" + port + path,
    { method: "POST", body, headers: { "content-type": "application/json" }, redirect: "error" });
  const nonce = randomUUID(), claim = packet({ action: "claim" }, nonce);
  for (const body of [packet({ action: "claim" }, nonce, other), packet({ action: "unknown" }),
    packet({ action: "claim", url: "not-allowed" }), packet({ action: "stored", hash: relay.invite.hash }),
    "x".repeat(8193)]) {
    assert.equal((await post(body)).status, 403);
    assert.equal(relay.status().phase, "invited");
  }
  const reply = response.parse(open(await (await post(claim)).text(), relay.invite.relay));
  assert.equal(reply.nonce, nonce);
  assert.equal(reply.task.action, "store");
  assert.equal((await post(claim)).status, 403);
  assert.equal((await post(packet({ action: "stored", hash: relay.invite.hash }))).status, 200);
  const wrong = packet({ action: "return", challenge: randomUUID(), copy: "wrong" });
  assert.equal((await post(wrong)).status, 403);
  assert.equal(relay.status().confirmed, 0);
  relay.revoke();
  assert.equal((await post(claim)).status, 403);
});

test("withdrawing while the first request is in flight never leaves a stored file or permits rejoining", async t => {
  const device = new TrialDevice();
  const relay = await startRelay(device.publicKey);
  t.after(async () => { await device.leave(); await relay.close(); });
  const starting = device.accept(relay.invite);
  const exit = device.leave();
  await assert.rejects(starting);
  assert.deepEqual(await exit, { cleaned: true, revoked: true });
  assert.equal(device.storedBytes, 0);
  assert.equal(device.localCopy, undefined);
  assert.equal(relay.status().phase, "revoked");
  await assert.rejects(device.accept(relay.invite), /CLOSED/);
});

test("expiry removes a confirmed replica from the relay's available count", async t => {
  let now = Date.now();
  const device = new TrialDevice(2048, () => now);
  const relay = await startRelay(device.publicKey, () => now);
  t.after(async () => { await device.leave(); await relay.close(); });
  await device.accept(relay.invite);
  await device.readBack();
  assert.equal(relay.status().confirmed, 1);
  now = relay.invite.expires;
  assert.deepEqual(relay.status(), { phase: "expired", confirmed: 0, sourceAvailable: true });
  assert.deepEqual(await device.leave(), { cleaned: true, revoked: false });
});
