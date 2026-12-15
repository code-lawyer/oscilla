import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";

const script = ["--import", "tsx", "experimental/storage/pilot/main.ts"];
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "oscilla-pilot-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

async function command(args: string[], expected = 0) {
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>(resolve => {
    execFile(process.execPath, [...script, ...args, "--json"], { encoding: "utf8", timeout: 45_000, windowsHide: true },
      (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? Number(error.code) : 0 }));
  });
  assert.equal(code, expected, args.slice(0, 2).join(" ") + " " + stdout.slice(0, 256) + stderr.slice(0, 300));
  assert.doesNotMatch(stdout + stderr, /BEGIN PRIVATE KEY|privateKey|signingKey|withdrawalWire/);
  return JSON.parse(stdout);
}

test("the standalone CLI is off by default and cannot create a home on an ambiguous or invalid command", async t => {
  const root = folder(t);
  const home = join(root, "未注册 设备");
  assert.equal((await command([])).state, "off");
  for (const args of [["device", "join"], ["device", "prepare", "--url", "elsewhere"],
    ["relay", "serve", "--accept"], ["device", "prepare", "--home", "repeated"]]) {
    assert.equal((await command([...args, "--home", home], 2)).ok, false);
    assert.equal(existsSync(home), false);
  }
});

async function prepared(t: TestContext) {
  const root = folder(t);
  const host = join(root, "用户 设备"), source = join(root, "relay 副本");
  const free = createServer();
  free.listen(0, "127.0.0.1");
  await once(free, "listening");
  const port = free.address();
  assert.ok(port && typeof port !== "string");
  await new Promise<void>(resolve => free.close(() => resolve()));
  const device = (action: string, flags: string[] = [], expected = 0) =>
    command(["device", action, "--home", host, ...flags], expected);
  const relay = (action: string, flags: string[] = [], expected = 0) =>
    command(["relay", action, "--home", source, ...flags], expected);
  const request = await device("prepare");
  const pairing = JSON.parse(readFileSync(request.file, "utf8"));
  assert.deepEqual(Object.keys(pairing).sort(), ["device", "format"]);
  const issued = await relay("prepare", ["--request", request.file, "--confirm", request.fingerprint,
    "--port", String(port.port), "--accept"]);
  assert.equal(JSON.parse(readFileSync(issued.file, "utf8")).device, pairing.device);
  const review = await device("review", ["--invite", issued.file, "--daily-kib", "512"]);
  assert.equal(review.fingerprint, issued.fingerprint);
  assert.equal(review.host, "127.0.0.1");
  assert.equal(review.bytes, JSON.parse(readFileSync(issued.file, "utf8")).bytes);
  assert.equal(review.limits.dailyKiB, 512);
  assert.equal(review.charge.initialKiB, 96);
  assert.equal(review.charge.readbackKiB, 64);
  assert.equal(review.charge.withdrawalKiB, 32);
  assert.match(review.visibility, /IP/);
  assert.match(review.exit, /device leave/);
  assert.equal(review.startsAutomatically, false);
  const flags = ["--invite", issued.file, "--confirm", issued.fingerprint, "--daily-kib", "512"];
  assert.equal((await device("join", flags, 2)).ok, false);
  assert.equal((await device("status")).state, "off");
  assert.equal((await device("join", [...flags, "--accept"])).state, "ready");
  return { host, source, device, relay, port: port.port, bytes: review.bytes };
}

test("standalone relay and contributor processes pair, transfer, pause, reboot and withdraw without a shared process channel", {
  timeout: 90_000,
}, async t => {
  const { source, device, relay, bytes } = await prepared(t);
  const server = spawn(process.execPath, [...script, "relay", "serve", "--home", source, "--json"],
    { windowsHide: true, stdio: "pipe" });
  const done = once(server, "exit");
  try {
    const out = createInterface({ input: server.stdout });
    const [line] = await once(out, "line", { signal: AbortSignal.timeout(15000) });
    assert.equal(JSON.parse(line).state, "listening");
    const result = await device("sync");
    assert.equal(result.transport, "TLSv1.3");
    assert.equal(result.state, "verified");
    assert.equal(result.storedBytes, bytes);
    if (process.platform === "win32") assert.ok(result.resources?.workerInJob);
    assert.equal((await device("pause")).state, "paused");
    assert.equal((await device("status")).state, "paused");
    assert.equal((await device("sync", [], 1)).error, "PAUSED");
    await device("resume");
    assert.equal((await device("sync")).downloaded, false);
    assert.equal((await relay("status")).readbacks, 2);
    assert.equal((await device("leave")).revocation, "pending");
    assert.equal((await device("notify")).revocation, "confirmed");
    assert.equal((await relay("status")).revoked, true);
    assert.equal((await device("status")).hasIdentity, false);
    server.stdin.end("stop\n");
    assert.equal((await done)[0], 0);
  } finally {
    if (server.exitCode === null && !server.killed) server.kill();
    await done;
  }
});

test("a separate CLI can pause an in-flight worker while its remote end is unavailable", { timeout: 70000 }, async t => {
  const { port, device } = await prepared(t);
  const stalled = createServer(socket => { socket.on("error", () => socket.destroy()); socket.resume(); });
  stalled.listen(port, "127.0.0.1");
  await once(stalled, "listening");
  const ready = once(stalled, "connection", { signal: AbortSignal.timeout(20_000) });
  const pending = device("sync", [], 1);
  try {
    const [socket] = await ready;
    try {
      const stopped = await device("pause");
      assert.equal(stopped.state, "paused");
      assert.equal((await pending).error, "PAUSED");
      const current = await device("status");
      assert.equal(current.state, "paused");
      assert.equal(current.storedBytes, 0);
      assert.equal(current.traffic.attempts, 1);
    } finally { socket.destroy(); }
  } finally {
    stalled.close();
    await pending;
  }
});

test("the local rehearsal requires opt-in, uses only loopback and leaves no active device or pending withdrawal", {
  timeout: 45_000,
}, async () => {
  assert.equal((await command(["demo"], 2)).error, "USAGE");
  assert.equal((await command(["demo", "--accept", "--lan"], 2)).error, "USAGE");
  assert.equal((await command(["demo", "--accept", "--home", "unrelated"], 2)).error, "USAGE");
  const receipt = await command(["demo", "--accept"]);
  assert.equal(receipt.host, "127.0.0.1");
  assert.equal(receipt.transport, "TLSv1.3");
  assert.ok(receipt.verifiedBytes > 0 && receipt.verifiedBytes <= 2048);
  assert.equal(receipt.readbacks, 1);
  assert.equal(receipt.local.state, "exited");
  assert.equal(receipt.local.storedBytes, 0);
  assert.equal(receipt.local.revocation, "confirmed");
  assert.equal(receipt.sourceAvailable, true);
  assert.equal(receipt.revoked, true);
  assert.equal(receipt.cleaned, true);
});

test("additional contributors require separate consent and a targeted CLI revocation cannot close a sibling grant", {
  timeout: 50000,
}, async t => {
  const { host, source, relay } = await prepared(t);
  const other = join(folder(t), "second");
  const request = await command(["device", "prepare", "--home", other]);
  const args = ["--request", request.file, "--confirm", request.fingerprint];
  assert.equal((await relay("add", args, 2)).error, "USAGE");
  const invitation = await relay("add", [...args, "--accept"]);
  assert.notEqual(invitation.file, join(source, "invitation.oscilla-pair.json"));
  assert.equal((await command(["device", "review", "--home", other, "--invite", invitation.file])).fingerprint,
    invitation.fingerprint);
  assert.equal((await command(["device", "review", "--home", host, "--invite", invitation.file], 1)).error, "WRONG_DEVICE");
  const before = await relay("status");
  assert.equal(before.grants.length, 2);
  assert.equal(before.grants[1].deviceFingerprint, request.fingerprint);
  assert.equal((await relay("revoke", [], 2)).error, "USAGE");
  assert.equal((await relay("revoke", ["--lease", before.grants[0].lease, "--all"], 2)).error, "USAGE");
  const after = await relay("revoke", ["--lease", before.grants[1].lease]);
  assert.deepEqual(after.grants.map((grant: { revoked: boolean }) => grant.revoked), [false, true]);
  assert.equal((await relay("revoke", ["--all"])).stopped, true);
});

test("the optional multi-copy rehearsal verifies a surviving device after the first leaves and retires every identity", {
  timeout: 70_000,
}, async () => {
  for (const n of ["0", "6", "2.5"]) assert.equal((await command(["demo", "--accept", "--copies", n], 2)).error, "USAGE");
  const result = await command(["demo", "--copies", "3", "--accept"]);
  assert.equal(result.host, "127.0.0.1");
  assert.equal(result.copies, 3);
  assert.equal(result.readbacks, 4);
  assert.equal(result.survivorReadback, true);
  assert.equal(result.retired, 3);
  assert.equal(result.revoked, true);
  assert.equal(result.cleaned, true);
});

test("joining uses exactly the reviewed limits even when flags are omitted, and rejects changed limits", async t => {
  const root = folder(t);
  const home = ["--home", join(root, "device")];
  const request = await command(["device", "prepare", ...home]);
  const invitation = await command(["relay", "prepare", "--home", join(root, "relay"), "--accept",
    "--request", request.file, "--confirm", request.fingerprint]);
  const pair = [...home, "--invite", invitation.file];
  const joinArgs = ["device", "join", ...pair, "--confirm", invitation.fingerprint, "--accept"];
  assert.equal((await command(joinArgs, 1)).error, "REVIEW_FIRST");
  const review = await command(["device", "review", ...pair, "--daily-kib", "256", "--window-utc", "22:00-02:00"]);
  assert.equal((await command([...joinArgs, "--daily-kib", "512"], 1)).error, "REVIEW_CHANGED");
  assert.equal((await command(["device", "status", ...home])).state, "off");
  const result = await command(joinArgs);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.limits, review.limits);
  assert.equal(result.traffic.attempts, 0);
});
