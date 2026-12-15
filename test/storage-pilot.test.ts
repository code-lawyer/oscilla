import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Device } from "../experimental/storage/pilot/device.js";
import { loadConfig } from "../src/config.js";
import { OscillaStore } from "../src/db.js";
import { identity } from "../experimental/storage/wire.js";
import { describe } from "../experimental/storage/pilot/pair.js";
import { Relay } from "../experimental/storage/pilot/relay.js";

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-enrol-"));
  const cleanup: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, deviceHome: join(dir, "device"), relayHome: join(dir, "relay"),
    keep<T extends { close(): void | Promise<void> }>(object: T) {
      cleanup.push(() => object.close());
      return object;
    } };
}

async function setupPilot(t: TestContext, limits = {}, seconds = 3600) {
  const paths = workspace(t);
  const portCheck = createServer();
  portCheck.listen(0, "127.0.0.1");
  await once(portCheck, "listening");
  const address = portCheck.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => portCheck.close(() => resolve()));
  const device = paths.keep(Device.prepare(paths.deviceHome));
  const req = device.request();
  const relay = paths.keep(Relay.prepare(paths.relayHome, {
    request: req.data, confirm: req.fingerprint, accept: true, port: address.port, seconds,
  }));
  const invitation = relay.invitation();
  device.join({ invite: invitation.data, confirm: invitation.fingerprint, accept: true, ...limits });
  return { ...paths, device, relay, invitation };
}

test("a signed device request over pinned TLS retrieves only the approved copy and verifies a fresh readback", async t => {
  const { device, relay, keep, invitation } = await setupPilot(t);
  keep(await relay.listen());
  assert.equal(relay.status().lastVerified, null);
  assert.equal(device.status().storedBytes, 0);
  const receipt = await device.sync();
  assert.equal(receipt.transport, "TLSv1.3");
  assert.equal(receipt.storedBytes, invitation.data.bytes);
  assert.equal(receipt.state, "verified");
  assert.equal(receipt.downloaded, true);
  assert.ok(receipt.lastVerified);
  assert.equal(relay.status().lastVerified, receipt.lastVerified);
  assert.equal(relay.status().readbacks, 1);
  assert.equal((await device.sync()).downloaded, false);
  assert.equal(relay.status().readbacks, 2);
  assert.equal(relay.status().downloads, 1);
});

test("device registration stays offline, survives restart and exports only a public pairing request", async t => {
  const { deviceHome } = workspace(t);
  const device = Device.prepare(deviceHome);
  const request = device.request();
  try {
    assert.deepEqual(Object.keys(request.data).sort(), ["device", "format"]);
    assert.equal(request.data.format, "oscilla-device-1");
    assert.match(request.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(device.status().state, "off");
    assert.equal(device.status().storedBytes, 0);
    await assert.rejects(device.sync(), /NOT_JOINED/);
    assert.throws(() => Device.prepare(deviceHome), /EXISTS/);
  } finally { device.close(); }
  const again = Device.open(deviceHome);
  try {
    assert.deepEqual(again.request(), request);
    assert.equal(again.status().state, "off");
  } finally { again.close(); }
});

test("both parties confirm the exact invitation and both have to opt into a private LAN", t => {
  const { dir, deviceHome, relayHome, keep } = workspace(t);
  const device = keep(Device.prepare(deviceHome));
  const request = device.request();
  const setup = { request: request.data, confirm: request.fingerprint, accept: true, host: "192.168.12.8", port: 3342 };
  for (const override of [{}, { lan: true, accept: false }, { lan: true, confirm: "0".repeat(64) },
    { lan: true, host: "0.0.0.0" }, { lan: true, host: "example.org" }, { lan: true, host: "203.0.113.9" }]) {
    assert.throws(() => Relay.prepare(relayHome, { ...setup, ...override }));
  }
  const relay = keep(Relay.prepare(relayHome, { ...setup, lan: true }));
  const { data, fingerprint } = relay.invitation();
  relay.close();
  const reopened = keep(Relay.open(relayHome));
  assert.deepEqual(reopened.invitation(), { data, fingerprint });
  const preview = device.review(data);
  assert.equal(preview.fingerprint, fingerprint);
  assert.equal(preview.host, setup.host);
  assert.throws(() => device.review({ ...data, hash: "0".repeat(64) }), /UNAPPROVED/);
  assert.throws(() => device.review({ ...data, bytes: data.bytes + 1 }), /UNAPPROVED/);
  assert.throws(() => reopened.add({ request: request.data, confirm: request.fingerprint, accept: true }), /LAN_NOT_APPROVED/);
  assert.equal(preview.bytes, 189);
  assert.match(preview.text, /合成的公开痕迹/);
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE KEY/);
  assert.equal(device.status().state, "off");
  const join = { invite: data, confirm: fingerprint, lan: true, accept: true };
  const second = keep(Device.prepare(dir + "/other"));
  assert.throws(() => second.join(join), /WRONG_DEVICE/);
  for (const override of [{ lan: false }, { accept: false }, { confirm: "0".repeat(64) },
    { invite: { ...data, port: 4430 } }, { invite: { ...data, dest: "other" } }]) {
    assert.throws(() => device.join({ ...join, ...override }));
    assert.equal(device.status().state, "off");
  }
  assert.throws(() => device.join(join), /WINDOWS_LIMITS_REQUIRED/);
  if (process.platform !== "win32") {
    assert.throws(() => device.join({ ...join, limits: { windows: {} } }), /WINDOWS_REQUIRED/);
    return;
  }
  const guarded = { ...join, limits: { windows: {} } };
  device.join(guarded);
  assert.equal(device.status().state, "ready");
  assert.equal(device.status().storedBytes, 0);
  assert.throws(() => device.join(guarded), /ALREADY_JOINED/);
});

test("going offline preserves one copy across independent restarts and a replacement relay cannot impersonate the original", async t => {
  const { device, relay, deviceHome, relayHome, dir, keep, invitation } = await setupPilot(t);
  const handle = keep(await relay.listen());
  const initial = await device.sync();
  await handle.close();
  relay.close();
  await assert.rejects(device.sync(), /OFFLINE/);
  assert.equal(device.status().state, "offline");
  assert.equal(device.status().storedBytes, initial.storedBytes);
  const req = device.request();
  device.close();
  const next = keep(Device.open(deviceHome));
  assert.equal(next.status().state, "offline");
  const other = keep(Relay.prepare(join(dir, "replacement"), { request: req.data, confirm: req.fingerprint,
    accept: true, port: invitation.data.port }));
  const replacement = keep(await other.listen());
  await assert.rejects(next.sync(), /UNTRUSTED/);
  assert.equal(other.status().downloads, 0);
  assert.equal(other.status().readbacks, 0);
  await replacement.close();
  const authority = keep(Relay.open(relayHome));
  keep(await authority.listen());
  const restored = await next.sync();
  assert.equal(restored.downloaded, false);
  assert.equal(restored.state, "verified");
  assert.equal(authority.status().readbacks, 2);
  assert.equal(authority.status().downloads, 1);
});

test("pause from another console interrupts a transfer, persists across restart and requires explicit resume", async t => {
  const { deviceHome, device, relay, keep, invitation } = await setupPilot(t);
  const other = keep(Device.open(deviceHome));
  const offline = createServer();
  offline.listen(invitation.data.port, "127.0.0.1");
  await once(offline, "listening");
  const pending = once(offline, "connection");
  const working = device.sync();
  const [peer] = await pending;
  try {
    assert.equal(other.status().state, "working");
    await assert.rejects(other.sync(), /BUSY/);
    other.pause();
    await assert.rejects(working, /PAUSED/);
    assert.equal(device.status().storedBytes, 0);
    assert.equal(device.status().state, "paused");
  } finally {
    peer.destroy();
    offline.close();
    await working.catch(() => {});
  }
  device.close();
  const next = keep(Device.open(deviceHome));
  assert.equal(next.status().state, "paused");
  await assert.rejects(next.sync(), /PAUSED/);
  keep(await relay.listen());
  assert.equal(relay.status().downloads, 0);
  next.resume();
  assert.equal(next.status().state, "ready");
  assert.equal((await next.sync()).state, "verified");
});

test("offline exit deletes the replica and signing identity first, then retries only the revocation receipt", async t => {
  const { deviceHome, relayHome, keep, device, relay, invitation } = await setupPilot(t);
  const server = keep(await relay.listen());
  await device.sync();
  await server.close();
  const local = device.leave();
  assert.equal(local.state, "exited");
  assert.equal(local.storedBytes, 0);
  assert.equal(local.hasIdentity, false);
  assert.equal(local.revocation, "pending");
  assert.equal(relay.status().revoked, false);
  assert.throws(() => device.request(), /CLOSED/);
  await assert.rejects(device.notify(), /OFFLINE/);
  device.close();
  relay.close();
  const next = keep(Device.open(deviceHome));
  assert.equal(next.status().revocation, "pending");
  await assert.rejects(next.sync(), /CLOSED/);
  assert.throws(() => next.join({ invite: invitation.data, accept: true, confirm: invitation.fingerprint }), /CLOSED/);
  const remote = keep(Relay.open(relayHome));
  keep(await remote.listen());
  assert.equal((await next.notify()).revocation, "confirmed");
  assert.equal(remote.status().revoked, true);
  assert.equal(remote.status().sourceAvailable, true);
  assert.equal(remote.status().readbacks, 1);
  assert.equal(next.leave().revocation, "confirmed");
});

test("a relay operator can withdraw access from a separate session and prevent any further copy", async t => {
  const { device, relay, keep, relayHome } = await setupPilot(t);
  keep(await relay.listen());
  await device.sync();
  const admin = keep(Relay.open(relayHome));
  admin.revoke();
  assert.equal(relay.status().revoked, true);
  await assert.rejects(device.sync(), /REVOKED/);
  assert.equal(device.status().state, "exited");
  assert.equal(device.status().revocation, "confirmed");
  assert.equal(device.status().storedBytes, 0);
  assert.equal(relay.status().readbacks, 1);
  assert.equal(relay.status().sourceAvailable, true);
});

test("an expired paused invitation is retired on reopen without reconnecting, and cannot be resumed", async t => {
  const { device, relay, deviceHome, keep, invitation } = await setupPilot(t);
  keep(await relay.listen());
  await device.sync();
  device.pause();
  device.close();
  t.mock.timers.enable({ apis: ["Date"], now: invitation.data.expires });
  const next = keep(Device.open(deviceHome));
  assert.equal(next.status().state, "expired");
  assert.equal(next.status().storedBytes, 0);
  assert.equal(next.status().hasIdentity, false);
  assert.throws(() => next.resume(), /EXPIRED/);
  await assert.rejects(next.sync(), /EXPIRED/);
  assert.equal(relay.status().expired, true);
  assert.equal(relay.status().readbacks, 1);
});

test("the daily ceiling survives restarts, and blocks a second readback without contacting the relay", async t => {
  const { deviceHome, device, relay, keep } = await setupPilot(t, { limits: { dailyKiB: 128 } });
  const listener = keep(await relay.listen());
  const result = await device.sync();
  assert.equal(result.traffic.attempts, 3);
  assert.equal(result.traffic.chargedBytes, 96 * 1024);
  assert.ok(result.traffic.sentBytes > 0 && result.traffic.receivedBytes > result.storedBytes);
  device.close();
  const resumed = keep(Device.open(deviceHome));
  await assert.rejects(resumed.sync(), /DAILY_LIMIT/);
  assert.equal(resumed.status().traffic.remainingBytes, 32 * 1024);
  assert.equal(resumed.status().traffic.dataRemainingBytes, 0);
  assert.equal(resumed.status().state, "limited");
  assert.equal(relay.status().readbacks, 1);
  resumed.leave();
  assert.equal((await resumed.notify()).revocation, "confirmed");
  assert.equal(resumed.status().traffic.remainingBytes, 0);
  await listener.close();
});

test("a low local storage limit blocks downloads, and shrinking it needs explicit consent to remove an existing copy", async t => {
  const { device, relay, keep } = await setupPilot(t, { limits: { copyBytes: 512, reserveMiB: 32 } });
  keep(await relay.listen());
  const initial = await device.sync();
  assert.ok(initial.storedBytes > 128);
  assert.throws(() => device.configure({ copyBytes: 128 }), /PAUSE_FIRST/);
  device.pause();
  assert.throws(() => device.configure({ copyBytes: 128 }), /CONFIRM_DROP/);
  assert.equal(device.status().storedBytes, initial.storedBytes);
  const smaller = device.configure({ copyBytes: 128 }, true);
  assert.equal(smaller.storedBytes, 0);
  assert.throws(() => device.resume(), /COPY_LIMIT/);
  assert.equal(device.status().state, "paused");
  assert.equal(relay.status().sourceAvailable, true);
  assert.equal(relay.status().downloads, 1);
  device.configure({ copyBytes: 512 });
  device.resume();
  assert.equal((await device.sync()).downloaded, true);
  assert.equal(device.status().traffic.attempts, 6);
});

test("failed attempts cost budget, and only a new UTC date restores allowance", async t => {
  const { device, invitation } = await setupPilot(t, { limits: { dailyKiB: 128 } }, 86400);
  for (let i = 0; i < 3; i++) await assert.rejects(device.sync(), /OFFLINE/);
  assert.equal(device.status().traffic.attempts, 3);
  await assert.rejects(device.sync(), /DAILY_LIMIT/);
  const tomorrow = Math.ceil(invitation.data.issued / 86400000) * 86400000;
  t.mock.timers.enable({ apis: ["Date"], now: tomorrow });
  assert.equal(device.status().traffic.attempts, 0);
  assert.equal(device.status().traffic.dataRemainingBytes, 96 * 1024);
  assert.equal(device.status().state, "ready");
  assert.equal(device.status().problem, null);
  await assert.rejects(device.sync(), /OFFLINE/);
  assert.equal(device.status().traffic.attempts, 1);
  t.mock.timers.setTime(invitation.data.issued);
  await assert.rejects(device.sync(), /CLOCK_BACKWARD/);
  assert.equal(device.status().traffic.attempts, 1);
});

test("a Windows transfer is admitted only after its job reports the selected hard CPU and aggregate memory limits", {
  skip: process.platform !== "win32",
}, async t => {
  const { device, relay, keep } = await setupPilot(t, { limits: {
    windows: { cpuPercent: 20, memoryMiB: 384, idleSeconds: 0 },
  } });
  keep(await relay.listen());
  const result = await device.sync();
  assert.equal(result.state, "verified");
  assert.equal(result.resources?.cpuPercent, 20);
  assert.equal(result.resources?.memoryMiB, 384);
  assert.equal(result.resources?.workerInJob, true);
  assert.ok(result.resources && result.resources.peakBytes > 0 && result.resources.peakBytes <= 384 * 1024 * 1024);
  assert.equal(relay.status().readbacks, 1);
});

test("the device refuses a low-disk transfer before connecting and checks its local UTC window on every run", async t => {
  const { device, relay, keep } = await setupPilot(t);
  keep(await relay.listen());
  const minutes = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  const fmt = (delta: number) => new Date(((minutes + delta) % 1440) * 60_000).toISOString().slice(11, 16);
  device.pause();
  device.configure({ windowUTC: fmt(10) + "-" + fmt(60) });
  device.resume();
  await assert.rejects(device.sync(), /OUTSIDE_HOURS/);
  assert.equal(device.status().state, "waiting");
  assert.equal(device.status().traffic.attempts, 0);
  device.pause();
  device.configure({ windowUTC: fmt(1430) + "-" + fmt(10) });
  device.resume();
  const disk = t.mock.method(fs, "statfsSync", () => ({ bsize: 4096, bavail: 1 }));
  try {
    await assert.rejects(device.sync(), /DISK_LOW/);
    assert.equal(device.status().state, "limited");
    assert.equal(device.status().traffic.attempts, 0);
    assert.equal(relay.status().downloads, 0);
  } finally { disk.mock.restore(); }
  assert.equal((await device.sync()).state, "verified");
});

test("a damaged stored object is reported before any traffic and can be discarded locally for a new readback", async t => {
  const { device, relay, keep, invitation, deviceHome } = await setupPilot(t, { limits: { copyBytes: 256 } });
  keep(await relay.listen());
  const first = await device.sync();
  device.close();
  const storage = new DatabaseSync(join(deviceHome, "device.sqlite"));
  try { storage.exec("UPDATE state SET data=json_set(data,'$.copy','broken')"); }
  finally { storage.close(); }
  const next = keep(Device.open(deviceHome));
  const damaged = next.status();
  assert.equal(damaged.state, "stopped");
  assert.equal(damaged.problem, "INTEGRITY");
  assert.equal(damaged.copyState, "damaged");
  assert.deepEqual(damaged.target, { host: "127.0.0.1", port: invitation.data.port, expires: invitation.data.expires });
  await assert.rejects(next.sync(), /INTEGRITY/);
  assert.equal(next.status().traffic.attempts, first.traffic.attempts);
  assert.equal(relay.status().readbacks, 1);
  next.pause();
  next.configure({}, true);
  assert.equal(next.status().copyState, "none");
  assert.equal(next.status().remainingCopyBytes, 256);
  next.resume();
  const recovered = await next.sync();
  assert.equal(recovered.copyState, "intact");
  assert.equal(recovered.remainingCopyBytes, 256 - recovered.storedBytes);
  assert.equal(recovered.downloaded, true);
  assert.equal(relay.status().readbacks, 2);
  assert.equal(relay.status().sourceAvailable, true);
});

test("one source grants independent copies, keeps other devices working after a departure, and closes distribution explicitly", async t => {
  const { dir, keep, device, relay, relayHome, invitation } = await setupPilot(t);
  keep(await relay.listen());
  const operator = keep(Relay.open(relayHome));
  const another = keep(Device.prepare(join(dir, "another")));
  const req = another.request();
  const input = { request: req.data, confirm: req.fingerprint, accept: true };
  assert.throws(() => operator.add({ ...input, accept: false }));
  assert.throws(() => operator.add({ ...input, confirm: "f".repeat(64) }), /PAIRING_MISMATCH/);
  const second = operator.add(input);
  assert.throws(() => operator.add(input), /ALREADY_INVITED/);
  assert.notEqual(second.data.lease, invitation.data.lease);
  assert.equal(second.data.hash, invitation.data.hash);
  assert.equal(second.data.trace, invitation.data.trace);
  assert.equal(second.data.expires, invitation.data.expires);
  assert.equal(second.data.cert, invitation.data.cert);
  assert.throws(() => another.review(invitation.data), /WRONG_DEVICE/);
  another.join({ invite: second.data, confirm: second.fingerprint, accept: true });
  const results = await Promise.all([device.sync(), another.sync()]);
  assert.ok(results.every(receipt => receipt.state === "verified" && receipt.downloaded));
  assert.equal(operator.status().readbacks, 2);
  assert.equal(operator.status().grants.length, 2);
  assert.equal(operator.status().grants[1].deviceFingerprint, req.fingerprint);
  device.leave();
  assert.equal((await device.notify()).revocation, "confirmed");
  assert.equal(operator.status().revoked, false);
  assert.equal(operator.status().grants[0].revoked, true);
  assert.equal(operator.status().grants[1].revoked, false);
  assert.equal((await another.sync()).downloaded, false);
  assert.equal(relay.status().readbacks, 3);
  assert.equal(relay.status().sourceAvailable, true);
  const third = keep(Device.prepare(join(dir, "third")));
  const more = third.request();
  const issued = operator.add({ request: more.data, confirm: more.fingerprint, accept: true });
  third.join({ invite: issued.data, confirm: issued.fingerprint, accept: true });
  assert.throws(() => operator.revoke("unknown"), /UNKNOWN_LEASE/);
  operator.revoke(second.data.lease);
  await assert.rejects(another.sync(), /REVOKED/);
  assert.equal(another.status().storedBytes, 0);
  assert.equal((await third.sync()).state, "verified");
  assert.deepEqual(operator.status().grants.map(g => g.readbacks), [1, 2, 1]);
  operator.revoke();
  assert.throws(() => operator.add(input), /DISTRIBUTION_STOPPED/);
  await assert.rejects(third.sync(), /REVOKED/);
  assert.equal(operator.status().sourceAvailable, true);
  assert.equal(operator.status().revoked, true);
});

test("an operator cannot reuse an exited device, exceed five invitations or extend the approval window", async t => {
  const { device, relay, keep, invitation } = await setupPilot(t);
  keep(await relay.listen());
  const first = device.request();
  const add = (request = describe({ format: "oscilla-device-1", device: identity().publicKey })) =>
    relay.add({ request: request.data, confirm: request.fingerprint, accept: true });
  device.leave();
  await device.notify();
  assert.throws(() => add(first), /ALREADY_INVITED/);
  for (let i = 0; i < 4; i++) assert.equal(add().data.expires, invitation.data.expires);
  assert.throws(() => add(), /INVITATION_LIMIT/);
  assert.equal(relay.status().grants.length, 5);
  assert.equal(relay.status().grants[0].revoked, true);
});

test("an interrupted first download survives restart without being counted as a readback until the device proves it", async t => {
  const { device, relay, keep, deviceHome, relayHome } = await setupPilot(t, { limits: { dailyKiB: 128 } });
  await assert.rejects(device.sync(), /OFFLINE/);
  const server = keep(await relay.listen());
  await assert.rejects(device.sync(), /DAILY_LIMIT/);
  assert.equal(device.status().copyState, "intact");
  assert.equal(device.status().lastVerified, null);
  assert.equal(relay.status().downloads, 1);
  assert.equal(relay.status().readbacks, 0);
  await server.close();
  device.close();
  relay.close();
  const restored = keep(Device.open(deviceHome));
  const source = keep(Relay.open(relayHome));
  keep(await source.listen());
  assert.equal(restored.status().state, "limited");
  restored.pause();
  restored.configure({ dailyKiB: 256 });
  restored.resume();
  const final = await restored.sync();
  assert.equal(final.downloaded, false);
  assert.equal(final.traffic.attempts, 5);
  assert.equal(source.status().readbacks, 1);
  assert.equal(source.status().downloads, 1);
});

test("all five invited devices can start the same readback round together", async t => {
  const { device, relay, keep, dir } = await setupPilot(t);
  const devices = [device];
  while (devices.length < 5) {
    const extra = keep(Device.prepare(join(dir, "other-" + devices.length)));
    const req = extra.request();
    const invite = relay.add({ request: req.data, confirm: req.fingerprint, accept: true });
    extra.join({ invite: invite.data, confirm: invite.fingerprint, accept: true });
    devices.push(extra);
  }
  keep(await relay.listen());
  const results = await Promise.allSettled(devices.map(d => d.sync()));
  assert.deepEqual(results.map(result => result.status), Array(5).fill("fulfilled"));
  assert.deepEqual(relay.status().grants.map(g => g.readbacks), [1, 1, 1, 1, 1]);
});

test("an accidental Ocean DB_PATH cannot initialize tables in either pilot database", async t => {
  const { deviceHome, relayHome, device, relay } = await setupPilot(t);
  device.close();
  relay.close();
  assert.throws(() => Relay.open(deviceHome).close(), /STORAGE/);
  assert.throws(() => Device.open(relayHome).close(), /STORAGE/);
  for (const dbPath of [join(deviceHome, "device.sqlite"), join(relayHome, "relay.sqlite")]) {
    const config = loadConfig({ dbPath, peers: [], seedDemo: false, nodeId: "local",
      publicUrl: "http://127.0.0.1", syncIntervalMs: 0 });
    const before = fs.readFileSync(dbPath);
    assert.throws(() => new OscillaStore(config).close(), /storage pilot/);
    assert.ok(fs.readFileSync(dbPath).equals(before));
    assert.equal(fs.existsSync(dbPath + "-wal"), false);
  }
});

function changeState(home: string, sql: string) {
  const db = new DatabaseSync(join(home, "device.sqlite"));
  try { db.exec(sql); }
  finally { db.close(); }
}

for (const fault of ["missing", "broken"]) {
  test("local exit survives a " + fault + " signing key and distinguishes unconfirmed withdrawal", async t => {
    const { device, relay, keep, deviceHome } = await setupPilot(t);
    const listener = keep(await relay.listen());
    await device.sync();
    await listener.close();
    device.close();
    changeState(deviceHome, fault === "missing"
      ? "UPDATE state SET data=json_remove(data,'$.key')"
      : "UPDATE state SET data=json_set(data,'$.key','broken')");
    const restored = keep(Device.open(deviceHome));
    const after = restored.leave();
    assert.equal(after.storedBytes, 0);
    assert.equal(after.hasIdentity, false);
    assert.equal(after.state, "exited");
    assert.equal(after.revocation, "manual");
    assert.equal(relay.status().revoked, false);
    assert.equal(relay.status().sourceAvailable, true);
    restored.close();
    const reopened = keep(Device.open(deviceHome));
    assert.equal(reopened.leave().revocation, "manual");
    assert.equal(reopened.status().copyState, "none");
    await assert.rejects(reopened.notify(), /NOT_PENDING/);
    await assert.rejects(reopened.sync(), /CLOSED/);
  });
}

test("a past readback cannot certify a missing copy", async t => {
  const { device, relay, keep, deviceHome } = await setupPilot(t);
  keep(await relay.listen());
  const receipt = await device.sync();
  device.close();
  changeState(deviceHome, "UPDATE state SET data=json_remove(data,'$.copy')");
  const next = keep(Device.open(deviceHome));
  const state = next.status();
  assert.equal(state.lastVerified, receipt.lastVerified);
  assert.equal(state.copyState, "none");
  assert.equal(state.state, "ready");
  assert.equal((await next.sync()).downloaded, true);
  assert.equal(relay.status().readbacks, 2);
});

test("shrinking today's limit cannot spend the withdrawal reserve", async t => {
  const { device, relay, keep } = await setupPilot(t, { limits: { dailyKiB: 512 } });
  keep(await relay.listen());
  await device.sync();
  await device.sync();
  device.pause();
  assert.equal(device.status().traffic.chargedBytes, 160 * 1024);
  assert.throws(() => device.configure({ dailyKiB: 128 }), /WITHDRAWAL_RESERVE/);
  assert.equal(device.status().state, "paused");
  assert.equal(device.status().limits.dailyKiB, 512);
  assert.equal(device.configure({ dailyKiB: 192 }).traffic.dataRemainingBytes, 0);
  device.leave();
  assert.equal((await device.notify()).revocation, "confirmed");
});
