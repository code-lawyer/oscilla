import { randomUUID } from "node:crypto";
import fs, {
  closeSync, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { request as post } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, content, digest, host, identity, invitation, type Invitation, maxCopy, maxLease,
  open, path, receive, request, response } from "./wire.js";

function requireRoom(bytes: number) {
  check(!tmpdir().startsWith("\\\\") && !tmpdir().startsWith("//"), "UNAVAILABLE");
  const { bavail, bsize } = fs.statfsSync(tmpdir());
  check(bavail * bsize >= 32 * 1024 * 1024 + bytes, "QUOTA");
}

function exchange(invite: Invitation, wire: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const req = post({ host, port: invite.port, path, method: "POST", agent: false, signal, maxHeaderSize: 4096,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(wire) } }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error("DENIED"));
      } else receive(res).then(resolve, reject);
    });
    req.on("error", reject);
    req.end(wire);
  });
}

export class TrialDevice {
  private readonly key = identity();
  readonly publicKey = this.key.publicKey;
  private readonly cancel = new AbortController();
  private invite?: Invitation;
  private challenge?: string;
  private timer?: NodeJS.Timeout;
  private leaving?: Promise<{ cleaned: boolean; revoked: boolean }>;
  private folder?: string;
  private bytes = 0;
  get storedBytes() { return this.bytes; }
  // The random local path is never sent to the relay.
  get localCopy() { return this.folder && join(this.folder, "public.json"); }

  constructor(private readonly quota = maxCopy, private readonly now = Date.now) {}

  private async send(task: unknown) {
    const grant = this.invite!;
    const nonce = randomUUID();
    const wire = this.key.seal(request.parse({ lease: grant.lease, nonce, task }));
    const timeout = AbortSignal.timeout(3000);
    const signal = this.leaving ? timeout : AbortSignal.any([timeout, this.cancel.signal]);
    const raw = await exchange(grant, wire, signal);
    const reply = response.parse(open(raw, grant.relay));
    check(!signal.aborted && reply.lease === grant.lease && reply.nonce === nonce, "DENIED");
    check(this.now() < grant.expires, "EXPIRED");
    return reply.task;
  }

  private verify(copy: string) {
    const grant = this.invite!;
    check(Buffer.byteLength(copy) === grant.bytes && digest(copy) === grant.hash, "INTEGRITY");
    check(content.parse(JSON.parse(copy)).trace === grant.trace, "INTEGRITY");
  }

  async accept(input: Invitation) {
    check(!this.invite && !this.cancel.signal.aborted, "CLOSED");
    const grant = invitation.parse(input);
    check(grant.device === this.publicKey, "DENIED");
    const ttl = grant.expires - this.now();
    check(ttl > 0 && ttl <= maxLease, "EXPIRED");
    check(Number.isSafeInteger(this.quota) && grant.bytes <= this.quota, "QUOTA");
    requireRoom(grant.bytes);
    this.invite = grant;
    this.timer = setTimeout(() => void this.leave(), ttl);
    this.timer.unref();
    try {
      const offer = await this.send({ action: "claim" });
      check(offer.action === "store");
      this.verify(offer.copy);
      requireRoom(grant.bytes);
      check(!this.cancel.signal.aborted && this.now() < grant.expires, "CLOSED");
      this.folder = mkdtempSync(join(tmpdir(), "oscilla-public-copy-"));
      const file = openSync(this.localCopy!, "wx", 0o600);
      try {
        writeFileSync(file, offer.copy);
        fsyncSync(file);
        this.bytes = fstatSync(file).size;
        check(this.bytes === grant.bytes, "INTEGRITY");
      } finally { closeSync(file); }
      const receipt = await this.send({ action: "stored", hash: grant.hash });
      check(receipt.action === "read");
      this.challenge = receipt.challenge;
    } catch (error) {
      await this.leave();
      throw error;
    }
  }

  async readBack() {
    check(this.challenge && !this.cancel.signal.aborted, "CLOSED");
    const challenge = this.challenge;
    this.challenge = undefined;
    try {
      check(this.now() < this.invite!.expires, "EXPIRED");
      const path = this.localCopy!;
      const entry = lstatSync(path);
      check(entry.isFile() && entry.nlink === 1 && entry.size === this.bytes, "INTEGRITY");
      const file = openSync(path, "r");
      const data = Buffer.alloc(this.bytes);
      try {
        const stat = fstatSync(file);
        check(stat.isFile() && stat.dev === entry.dev && stat.ino === entry.ino && stat.size === this.bytes &&
          readSync(file, data, 0, this.bytes, 0) === this.bytes, "INTEGRITY");
      } finally { closeSync(file); }
      check(digest(data) === this.invite!.hash, "INTEGRITY");
      const copy = data.toString("utf8");
      this.verify(copy);
      const result = await this.send({ action: "return", challenge, copy });
      check(result.action === "verified");
    } catch (error) {
      await this.leave();
      throw error;
    }
  }

  leave() {
    if (!this.leaving) {
      this.cancel.abort();
      clearTimeout(this.timer);
      this.challenge = undefined;
      // Local cleanup must not depend on a remote acknowledgement.
      this.leaving = Promise.resolve().then(async () => {
        if (this.folder) {
          try {
            unlinkSync(this.localCopy!);
            this.bytes = 0;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") this.bytes = 0;
          }
          try { rmdirSync(this.folder); this.folder = undefined; } catch { /* report local residue below */ }
        }
        let revoked = false;
        if (this.invite && this.now() < this.invite.expires) {
          try { revoked = (await this.send({ action: "leave" })).action === "revoked"; }
          catch { /* offline, expired or revoked elsewhere */ }
        }
        return { cleaned: !this.folder, revoked };
      });
    }
    return this.leaving;
  }
}
