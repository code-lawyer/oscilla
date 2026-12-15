import { execFileSync } from "node:child_process";
import { createPrivateKey, randomUUID, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "../fixture.js";
import { check, digest, open } from "../wire.js";
import { request, response, type Result, serve } from "./transport.js";
import { describe, invitation, type Invitation, issue, loopback, review } from "./pair.js";
import { State } from "./state.js";
import { maxContributors } from "./limits.js";

interface Authority {
  key: string;
  original: string;
  grants: Grant[];
  stopped?: boolean;
}
interface Grant {
  invite: Invitation;
  lastSeq: number;
  nonce?: string;
  lastVerified: number | null;
  readbacks: number;
  downloads: number;
  revoked?: boolean;
}

const additional = issue.pick({ request: true, accept: true, confirm: true, lan: true });

function fresh(invite: Invitation): Grant {
  return { invite, lastSeq: 0, lastVerified: null, readbacks: 0, downloads: 0 };
}

// At most five public keys per experiment, including retired grants. No
// unverified lease or device identifier is used to select database records.
function authenticate(wire: string, grants: Grant[]) {
  for (const { invite } of grants) {
    let signed: unknown;
    try { signed = open(wire, invite.device); }
    catch { continue; }
    const msg = request.parse(signed);
    check(msg.lease === invite.lease, "DENIED");
    return msg;
  }
  throw new Error("DENIED");
}

function grantFor(s: Authority, lease: string) {
  const grant = s.grants.find(g => g.invite.lease === lease);
  check(grant, "UNKNOWN_LEASE");
  return grant;
}

// Only the operator creates a certificate. OpenSSL writes both PEM blocks to
// the pipe and no shell, certificate store or standalone key file is involved.
function certificate(host: string) {
  const paths = process.platform === "win32"
    ? [join(process.env.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "openssl.exe")]
    : ["/usr/bin/openssl", "/usr/local/bin/openssl", "/opt/homebrew/bin/openssl"];
  const binary = paths.find(path => existsSync(path));
  check(binary, "OPENSSL_REQUIRED");
  try {
    const pem = execFileSync(binary, ["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-x509", "-keyout", "-", "-sha256", "-days", "2", "-subj", "/CN=Oscilla Storage Pilot",
      "-addext", "subjectAltName=IP:" + host, "-addext", "basicConstraints=critical,CA:FALSE",
      "-addext", "extendedKeyUsage=serverAuth", "-addext", "keyUsage=critical,digitalSignature"], {
      windowsHide: true, encoding: "utf8", timeout: 10_000, maxBuffer: 8192, stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot },
    });
    const cert = new X509Certificate(pem);
    const key = createPrivateKey(pem);
    check(cert.checkPrivateKey(key));
    return { cert: cert.raw.toString("base64url"), key: key.export({ format: "pem", type: "pkcs8" }).toString() };
  } catch { throw new Error("CERTIFICATE"); }
}

export class Relay {
  private constructor(private readonly store: State<Authority>) {}
  static prepare(home: string, input: unknown) {
    const opts = issue.parse(input);
    check(opts.host === loopback || opts.lan, "LAN_NOT_APPROVED");
    check(describe(opts.request).fingerprint === opts.confirm, "PAIRING_MISMATCH");
    const { key, cert } = certificate(opts.host);
    const source = fixture();
    try {
      const original = source.read();
      const issued = Date.now();
      const invite = invitation.parse({ format: "oscilla-public-copy-2", lease: randomUUID(), device: opts.request.device,
        host: opts.host, port: opts.port, cert, issued, expires: issued + opts.seconds * 1000,
        trace: source.id, hash: digest(original), bytes: Buffer.byteLength(original) });
      review(invite, opts.request.device, issued);
      return new Relay(new State<Authority>(home, "relay", { grants: [fresh(invite)], key, original }));
    } finally { source.store.close(); }
  }
  static open(home: string) { return new Relay(new State<Authority>(home, "relay")); }
  invitation() { return describe(invitation.parse(this.store.read().grants[0].invite)); }
  add(input: unknown) {
    const opts = additional.parse(input);
    check(describe(opts.request).fingerprint === opts.confirm, "PAIRING_MISMATCH");
    return this.store.update(s => {
      const base = s.grants[0].invite;
      check(!s.stopped, "DISTRIBUTION_STOPPED");
      check(base.host === loopback || opts.lan, "LAN_NOT_APPROVED");
      check(!s.grants.some(g => g.invite.device === opts.request.device), "ALREADY_INVITED");
      check(s.grants.length < maxContributors, "INVITATION_LIMIT");
      check(digest(s.original) === base.hash, "INTEGRITY");
      const next = invitation.parse({ ...base, device: opts.request.device, lease: randomUUID() });
      review(next, opts.request.device, Date.now());
      s.grants.push(fresh(next));
      return describe(next);
    });
  }
  revoke(lease?: string) {
    this.store.update(s => {
      const targets = lease === undefined ? s.grants : [grantFor(s, lease)];
      if (lease === undefined) s.stopped = true;
      for (const grant of targets) { grant.revoked = true; delete grant.nonce; }
    });
    return this.status();
  }
  status() {
    const { grants, original, stopped } = this.store.read();
    const invite = grants[0].invite;
    return {
      lastVerified: Math.max(...grants.map(g => g.lastVerified ?? 0)) || null,
      downloads: grants.reduce((n, g) => n + g.downloads, 0),
      readbacks: grants.reduce((n, g) => n + g.readbacks, 0),
      revoked: grants.every(g => g.revoked), stopped: !!stopped, expired: Date.now() >= invite.expires,
      sourceAvailable: digest(original) === invite.hash,
      grants: grants.map(g => ({
        lease: g.invite.lease, expires: g.invite.expires, revoked: !!g.revoked,
        deviceFingerprint: describe({ format: "oscilla-device-1", device: g.invite.device }).fingerprint,
        downloads: g.downloads, readbacks: g.readbacks, lastVerified: g.lastVerified,
      })),
    };
  }
  async listen(lan = false) {
    const { grants, key } = this.store.read();
    const invite = grants[0].invite;
    check(invite.host === loopback || lan, "LAN_NOT_APPROVED");
    review(invite, invite.device, Date.now());
    return serve(invite, key, wire => {
      const msg = authenticate(wire, this.store.read().grants);
      return this.store.update(authority => {
        const s = grantFor(authority, msg.lease);
        const { invite } = s;
        const { original } = authority;
        // A lost exit receipt may be requested again, even after revocation.
        if (msg.task.action === "withdraw" || s.revoked) {
          s.revoked = true;
          delete s.nonce;
          return JSON.stringify({ lease: invite.lease, id: msg.id, result: { action: "revoked" } });
        }
        check(msg.seq > s.lastSeq && Date.now() < s.invite.expires, "DENIED");
        s.lastSeq = msg.seq;
        check(digest(original) === invite.hash, "INTEGRITY");
        const { task } = msg;
        let result: Result;
        if (task.action === "fetch") {
          s.downloads++;
          delete s.nonce;
          result = { action: "store", copy: original };
        } else if (task.action === "challenge") {
          s.nonce = randomUUID();
          result = { action: "read", nonce: s.nonce };
        } else {
          check(s.nonce === task.nonce && task.copy === original, "INTEGRITY");
          delete s.nonce;
          s.lastVerified = Date.now();
          s.readbacks++;
          result = { action: "verified", at: s.lastVerified };
        }
        return JSON.stringify(response.parse({ lease: invite.lease, id: msg.id, result }));
      });
    });
  }
  close() { this.store.close(); }
}
