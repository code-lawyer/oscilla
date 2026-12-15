import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { check, digest, seal } from "../wire.js";
import { exchange, type Task } from "./transport.js";
import { consent, describe, type Invitation, loopback, registration, review } from "./pair.js";
import { State } from "./state.js";
import { type Limits, type Usage, type WindowsBudget, block, policy, emptyUsage, traffic, reserve, count, room, inWindow } from "./limits.js";
import { checkWindows, runWindows } from "./windows.js";

interface Local {
  device: string;
  key?: string;
  revocation?: "pending" | "confirmed" | "unneeded" | "expired" | "manual";
  withdrawal?: { id: string; wire: string };
  preview?: { fingerprint: string; limits: Limits };
  invite?: Invitation;
  seq: number;
  copy?: string;
  lastVerified: number | null;
  limits: Limits;
  usage: Usage;
  problem?: string;
  paused?: boolean;
  work?: { id: string; until: number };
}

function copyState(s: Local) {
  if (s.copy === undefined) return "none";
  return typeof s.copy === "string" && digest(s.copy) === s.invite?.hash ? "intact" : "damaged";
}

function signingKey(s: Local) {
  if (!s.key) return null;
  try {
    const key = createPrivateKey({ key: Buffer.from(s.key, "base64url"), type: "pkcs8", format: "der" });
    const publicKey = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
    return key.asymmetricKeyType === "ed25519" && publicKey === s.device ? key : null;
  } catch { return null; }
}

function active(s: Local, job?: string) {
  check(s.revocation !== "expired", "EXPIRED");
  check(s.key, "CLOSED");
  check(s.invite, "NOT_JOINED");
  check(!s.paused, "PAUSED");
  check(copyState(s) !== "damaged", "INTEGRITY");
  check(Date.now() < s.invite.expires, "EXPIRED");
  if (job) {
    check(s.work?.id === job && Date.now() < s.work.until, "STOPPED");
    check(inWindow(s.limits), "OUTSIDE_HOURS");
  }
  return s.invite;
}

function signed(s: Local, task: Task) {
  check(s.key && s.invite, "CLOSED");
  const id = randomUUID();
  const key = signingKey(s);
  check(key && s.invite.device === s.device, "IDENTITY_UNAVAILABLE");
  const wire = seal({ id, seq: ++s.seq, lease: s.invite.lease, task }, key);
  return { id, wire };
}

function stop(s: Local, reason: Local["revocation"]) {
  delete s.key;
  delete s.preview;
  delete s.copy;
  delete s.work;
  delete s.paused;
  delete s.problem;
  s.revocation = reason;
  if (reason !== "pending") {
    delete s.invite;
    delete s.withdrawal;
  }
}

export class Device {
  private constructor(private readonly store: State<Local>) {}
  static prepare(home: string) {
    const keys = generateKeyPairSync("ed25519");
    const device = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    const key = keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
    return new Device(new State<Local>(home, "device", { device, key, seq: 0, lastVerified: null,
      limits: policy.parse({}), usage: emptyUsage() }));
  }
  static open(home: string) {
    const device = new Device(new State<Local>(home, "device"));
    try { device.expire(); return device; }
    catch (error) { device.close(); throw error; }
  }
  private expire() {
    const { invite } = this.store.read();
    if (invite && Date.now() >= invite.expires) {
      this.store.update(s => { if (s.invite && Date.now() >= s.invite.expires) stop(s, "expired"); });
    }
  }
  request() {
    const current = this.store.read();
    check(current.key, "CLOSED");
    check(signingKey(current), "IDENTITY_UNAVAILABLE");
    const data = { format: "oscilla-device-1", device: current.device };
    return describe(registration.parse(data));
  }
  review(input: unknown, limits?: Limits) {
    const info = review(input, this.store.read().device, Date.now());
    if (limits) this.store.update(s => {
      check(s.key && !s.invite, "NOT_AVAILABLE");
      s.preview = { fingerprint: info.fingerprint, limits: policy.parse(limits) };
    });
    return info;
  }
  reviewedLimits(fingerprint: string) {
    const { preview } = this.store.read();
    check(preview?.fingerprint === fingerprint, "REVIEW_FIRST");
    return policy.parse(preview.limits);
  }
  join(input: unknown) {
    const { invite, accept, lan, confirm, limits } = consent.parse(input);
    check(accept && (invite.host === loopback || lan), "LAN_NOT_APPROVED");
    const current = this.store.read();
    check(current.key, "CLOSED");
    check(signingKey(current), "IDENTITY_UNAVAILABLE");
    check(!current.invite, "ALREADY_JOINED");
    check(review(invite, current.device, Date.now()).fingerprint === confirm, "PAIRING_MISMATCH");
    check(invite.host === loopback || limits.windows, "WINDOWS_LIMITS_REQUIRED");
    checkWindows(limits.windows);
    this.store.update(s => {
      check(s.key, "CLOSED");
      check(!s.invite, "ALREADY_JOINED");
      check(review(invite, s.device, Date.now()).fingerprint === confirm, "PAIRING_MISMATCH");
      if (s.preview) {
        check(s.preview.fingerprint === confirm && JSON.stringify(s.preview.limits) === JSON.stringify(limits), "REVIEW_CHANGED");
      }
      room(this.store.home, limits, invite.bytes);
      s.invite = invite;
      s.limits = limits;
      delete s.preview;
    });
  }
  status() {
    this.expire();
    const data = this.store.read();
    const { lastVerified, invite, copy, paused, work, revocation, limits } = data;
    const hasIdentity = !!signingKey(data);
    const target = invite ? { host: invite.host, port: invite.port, expires: invite.expires } : null;
    const health = copyState(data);
    const storedBytes = typeof copy === "string" ? Buffer.byteLength(copy) : 0;
    const usage = traffic(data);
    const cleared = data.problem === "DAILY_LIMIT" && usage.day > data.usage.day ||
      data.problem === "OUTSIDE_HOURS" && inWindow(limits);
    const problem = !revocation && !hasIdentity ? "IDENTITY_UNAVAILABLE"
      : health === "damaged" ? "INTEGRITY" : cleared ? undefined : data.problem;
    const state = revocation === "expired" ? "expired" : revocation ? "exited" : !hasIdentity ? "stopped"
      : paused ? "paused" : work ? work.until > Date.now() ? "working" : "interrupted"
      : problem === "ACTIVE_USER" || problem === "OUTSIDE_HOURS" ? "waiting"
      : problem && ["DAILY_LIMIT", "DISK_LOW", "COPY_LIMIT"].includes(problem) ? "limited"
      : problem ? problem === "OFFLINE" ? "offline" : "stopped"
      : health === "intact" && lastVerified ? "verified" : invite ? "ready" : "off";
    return { state, target, lastVerified, storedBytes, copyState: health, problem: problem ?? null,
      remainingCopyBytes: Math.max(0, limits.copyBytes - storedBytes),
      hasIdentity, revocation: revocation ?? null, limits, traffic: usage,
      ...(revocation === "manual" ? { deviceFingerprint: describe({ format: "oscilla-device-1", device: data.device }).fingerprint } : {}) };
  }
  leave() {
    this.expire();
    this.store.update(s => {
      if (s.revocation) return stop(s, s.revocation);
      if (!s.invite) return stop(s, "unneeded");
      // Local erasure must not depend on having a usable signing key.
      try { s.withdrawal = signed(s, { action: "withdraw" }); }
      catch { return stop(s, "manual"); }
      stop(s, "pending");
    });
    return this.status();
  }
  async notify() {
    this.expire();
    const { withdrawal, invite, day } = this.store.update(s => {
      check(s.withdrawal && s.invite, "NOT_PENDING");
      review(s.invite, s.device, Date.now());
      return { withdrawal: s.withdrawal, invite: s.invite, day: reserve(s, true) };
    });
    const reply = await exchange(invite, withdrawal.wire, withdrawal.id, AbortSignal.timeout(5000));
    check(reply.result.action === "revoked", "DENIED");
    this.store.update(s => { count(s, day, reply.sent, reply.received); stop(s, "confirmed"); });
    return this.status();
  }
  pause() {
    this.store.update(s => {
      check(s.key && s.invite, "NOT_JOINED");
      s.paused = true;
      delete s.work;
    });
  }
  configure(changes: Partial<Limits>, dropCopy = false) {
    this.expire();
    if (changes.windows) checkWindows(policy.parse(changes).windows);
    this.store.update(s => {
      check(s.paused && s.key && s.invite, "PAUSE_FIRST");
      const limits = policy.parse({ ...s.limits, ...changes });
      check(s.invite.host === loopback || limits.windows, "WINDOWS_LIMITS_REQUIRED");
      if (limits.dailyKiB < s.limits.dailyKiB) {
        check(traffic({ usage: s.usage, limits }).remainingBytes >= block, "WITHDRAWAL_RESERVE");
      }
      if (s.copy !== undefined && (dropCopy || copyState(s) === "damaged" || Buffer.byteLength(s.copy) > limits.copyBytes)) {
        check(dropCopy === true, "CONFIRM_DROP");
        delete s.copy;
        s.lastVerified = null;
      }
      s.limits = limits;
    });
    return this.status();
  }
  resume() {
    this.expire();
    this.store.update(s => {
      check(s.revocation !== "expired", "EXPIRED");
      check(s.paused && s.invite, "NOT_PAUSED");
      check(copyState(s) !== "damaged", "INTEGRITY");
      review(s.invite, s.device, Date.now());
      room(this.store.home, s.limits, s.invite.bytes);
      s.paused = false;
      delete s.problem;
    });
  }

  private async send(task: Task, job: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const packet = this.store.update(s => {
      const grant = active(s, job);
      room(this.store.home, s.limits, grant.bytes);
      return { ...signed(s, task), grant, day: reserve(s) };
    });
    let reply;
    try {
      reply = await exchange(packet.grant, packet.wire, packet.id, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    } catch (error) {
      signal.throwIfAborted();
      active(this.store.read(), job);
      throw error;
    }
    this.store.update(s => count(s, packet.day, reply.sent, reply.received));
    if (reply.result.action === "revoked") {
      this.store.update(s => stop(s, "confirmed"));
      throw new Error("REVOKED");
    }
    return reply;
  }
  async sync() {
    this.expire();
    const data = this.store.read();
    const grant = active(data);
    const caps = data.limits.windows;
    check(grant.host === loopback || caps, "WINDOWS_LIMITS_REQUIRED");
    if (caps) return this.supervise(caps);
    return { ...await this.execute(), resources: null };
  }
  private async supervise(limits: WindowsBudget) {
    try {
      const result = await runWindows(this.store.home, limits);
      return { ...this.status(), ...result };
    } catch (error) {
      if (error instanceof Error && ["ACTIVE_USER", "WORKER_FAILED", "LIMITS_UNAVAILABLE"].includes(error.message)) {
        this.store.update(s => { if (s.key && !s.work) s.problem = error.message; });
      }
      throw error;
    }
  }
  static async runWithinJob(home: string, limits: WindowsBudget, signal: AbortSignal) {
    check(process.platform === "win32", "WINDOWS_REQUIRED");
    const device = Device.open(home);
    try { return await device.execute(limits, signal); }
    finally { device.close(); }
  }
  private async execute(limits?: WindowsBudget, external?: AbortSignal) {
    external?.throwIfAborted();
    const job = randomUUID();
    const { grant, downloaded } = this.store.update(s => {
      const grant = active(s);
      check(JSON.stringify(s.limits.windows) === JSON.stringify(limits), "LIMITS_CHANGED");
      check(!s.work || s.work.until <= Date.now(), "BUSY");
      review(grant, s.device, Date.now());
      s.work = { id: job, until: Date.now() + 25_000 };
      return { grant, downloaded: !s.copy };
    });
    const cancel = new AbortController();
    // Another local process may pause us. Never hold a database transaction
    // across I/O, and check the job again before every durable change.
    const watch = setInterval(() => {
      try { active(this.store.read(), job); }
      catch (error) { cancel.abort(error); }
    }, 100);
    try {
      const signal = external ? AbortSignal.any([external, cancel.signal]) : cancel.signal;
      const receipt = await this.transfer(job, grant, downloaded, signal);
      signal.throwIfAborted();
      this.store.update(s => {
        active(s, job);
        s.lastVerified = receipt.at;
        delete s.work;
        delete s.problem;
      });
      return { ...this.status(), transport: receipt.transport, downloaded };
    } catch (error) {
      this.store.update(s => {
        if (s.work?.id !== job) return;
        delete s.work;
        s.problem = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "STOPPED";
      });
      throw error;
    } finally { clearInterval(watch); }
  }
  private async transfer(job: string, grant: Invitation, downloaded: boolean, stop: AbortSignal) {
    if (downloaded) {
      const { result } = await this.send({ action: "fetch" }, job, stop);
      stop.throwIfAborted();
      check(result.action === "store" && digest(result.copy) === grant.hash, "INTEGRITY");
      this.store.update(s => {
        active(s, job);
        room(this.store.home, s.limits, grant.bytes);
        s.copy = result.copy;
      });
    }
    const { result } = await this.send({ action: "challenge" }, job, stop);
    check(result.action === "read", "DENIED");
    const copy = this.store.read().copy;
    check(copy && digest(copy) === grant.hash, "INTEGRITY");
    const proof = await this.send({ action: "prove", nonce: result.nonce, copy }, job, stop);
    check(proof.result.action === "verified", "DENIED");
    return { at: proof.result.at, transport: proof.transport };
  }
  close() { this.store.close(); }
}
