import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { fixture } from "./fixture.js";
import { check, digest, host, identity, invitation, maxLease, open, path, receive, request, response } from "./wire.js";

type Phase = "invited" | "issued" | "stored" | "verified" | "revoked" | "expired";

export async function startRelay(device: string, now = Date.now) {
  const relay = identity();
  const source = fixture();
  const approved = source.read();
  const lease = randomUUID(), challenge = randomUUID(), expires = now() + maxLease;
  const hash = digest(approved);
  let phase: Phase = "invited";
  function status() {
    if (phase !== "revoked" && now() >= expires) phase = "expired";
    return { phase, confirmed: phase === "verified" ? 1 : 0, sourceAvailable: source.read() === approved };
  }
  function dispatch(wire: string) {
    const message = request.parse(open(wire, device));
    const { task, nonce } = message;
    check(message.lease === lease && status().phase !== "expired" && phase !== "revoked", "DENIED");
    const reply = (next: Phase, result: unknown) => {
      const value = relay.seal(response.parse({ lease, nonce, task: result }));
      phase = next;
      return value;
    };
    if (task.action === "leave") return reply("revoked", { action: "revoked" });
    check(source.read() === approved, "UNAVAILABLE");
    if (task.action === "claim" && phase === "invited") return reply("issued", { action: "store", copy: approved });
    if (task.action === "stored" && phase === "issued" && task.hash === hash)
      return reply("stored", { action: "read", challenge });
    if (task.action === "return" && phase === "stored" && task.challenge === challenge && task.copy === approved)
      return reply("verified", { action: "verified" });
    throw new Error("DENIED");
  }

  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 3000, headersTimeout: 3000 }, async (req, res) => {
    try {
      check(req.method === "POST" && req.url === path && req.socket.remoteAddress === host);
      const wire = dispatch(await receive(req));
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(wire),
        "cache-control": "no-store", connection: "close" }).end(wire);
    } catch {
      res.writeHead(403, { connection: "close" }).end();
    }
  });
  server.maxConnections = 4;
  server.setTimeout(3000);
  const close = async () => {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    source.store.close();
  };
  try {
    server.listen(0, host);
    await once(server, "listening");
    const address = server.address();
    check(address && typeof address !== "string" && address.address === host);
    const invite = invitation.parse({ lease, device, relay: relay.publicKey, port: address.port, expires,
      trace: source.id, hash, bytes: Buffer.byteLength(approved) });
    return { invite: Object.freeze(invite), status, close, revoke: () => { phase = "revoked"; } };
  } catch (error) {
    await close();
    throw error;
  }
}
