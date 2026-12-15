import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { connect as tcp, type Socket } from "node:net";
import { checkServerIdentity, connect, createServer, type TLSSocket } from "node:tls";
import { z } from "zod";
import { check, maxWire } from "../wire.js";
import { type Invitation } from "./pair.js";
import { maxContributors } from "./limits.js";

const task = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("withdraw") }),
  z.strictObject({ action: z.literal("fetch") }),
  z.strictObject({ action: z.literal("challenge") }),
  z.strictObject({ action: z.literal("prove"), nonce: z.uuid(), copy: z.string().max(2048) }),
]);
export type Task = z.infer<typeof task>;
export const request = z.strictObject({
  lease: z.uuid(), seq: z.int().positive(), id: z.uuid(), task,
});
const answer = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("revoked") }),
  z.strictObject({ action: z.literal("store"), copy: z.string().max(2048) }),
  z.strictObject({ action: z.literal("read"), nonce: z.uuid() }),
  z.strictObject({ action: z.literal("verified"), at: z.int().positive() }),
]);
export const response = z.strictObject({ lease: z.uuid(), id: z.uuid(), result: answer });
export type Result = z.infer<typeof answer>;
const certificate = (invite: Invitation) => new X509Certificate(Buffer.from(invite.cert, "base64url"));

// One bounded JSON line in each direction. No proxy, DNS, redirects or arbitrary URLs.
async function read(socket: TLSSocket) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of socket.iterator({ destroyOnReturn: false })) {
    size += part.length;
    check(size <= maxWire + 1, "LIMIT");
    parts.push(part);
    if (part.includes(10)) {
      const data = Buffer.concat(parts);
      check(data.indexOf(10) === size - 1, "INVALID");
      return data.subarray(0, -1).toString("utf8");
    }
  }
  throw new Error("DISCONNECTED");
}

export async function serve(invite: Invitation, key: string, dispatch: (wire: string) => string) {
  const clients = new Set<Socket>();
  const server = createServer({ key, cert: certificate(invite).toString(), minVersion: "TLSv1.3",
    handshakeTimeout: 4000 }, async socket => {
    socket.on("error", () => socket.destroy());
    try {
      const reply = dispatch(await read(socket));
      check(Buffer.byteLength(reply) <= maxWire);
      socket.end(reply + "\n");
    } catch { socket.destroy(); }
  });
  // A client can begin its next exchange before TLS shutdown is observed
  // on the preceding socket. Allow one draining socket per active device.
  server.maxConnections = 2 * maxContributors;
  server.on("connection", socket => {
    clients.add(socket);
    const timer = setTimeout(() => socket.destroy(), 5000);
    socket.once("close", () => { clearTimeout(timer); clients.delete(socket); });
  });
  server.listen(invite.port, invite.host);
  await once(server, "listening");
  return {
    async close() {
      if (!server.listening) return;
      const done = new Promise<void>(resolve => server.close(() => resolve()));
      for (const socket of clients) socket.destroy();
      await done;
    },
  };
}

export async function exchange(invite: Invitation, wire: string, id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const cert = certificate(invite);
  const raw = tcp({ host: invite.host, port: invite.port, family: 4 });
  const socket = connect({ socket: raw, host: invite.host, minVersion: "TLSv1.3", rejectUnauthorized: true,
    ca: cert.toString(), checkServerIdentity: (_, peer) => checkServerIdentity(invite.host, peer) });
  const cancel = () => socket.destroy(new Error("STOPPED"));
  socket.on("error", () => { /* once/read handle failures, including late close */ });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    await once(socket, "secureConnect", { signal });
    const transport = socket.getProtocol();
    check(transport === "TLSv1.3" && socket.authorized && socket.getPeerCertificate().raw.equals(cert.raw), "CERTIFICATE");
    signal.throwIfAborted();
    socket.write(wire + "\n");
    const rawReply = await read(socket);
    const reply = response.parse(JSON.parse(rawReply));
    check(reply.lease === invite.lease && reply.id === id, "DENIED");
    return { transport, result: reply.result, sent: Buffer.byteLength(wire) + 1, received: Buffer.byteLength(rawReply) + 1 };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (/CERT|TLS|VERIFY|SSL|ISSUER|SELF_SIGNED/.test(code) || (error as Error).message === "CERTIFICATE") {
      throw new Error("UNTRUSTED");
    }
    throw new Error("OFFLINE");
  } finally {
    signal.removeEventListener("abort", cancel);
    socket.destroy();
    raw.destroy();
  }
}
