import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { connect as tcp } from "node:net";
import { checkServerIdentity, connect, type TLSSocket } from "node:tls";
import { z } from "zod";
import { HabitatError, parse, ref, requireThat } from "../../src/habitat/common.js";

export const loopback = "127.0.0.1";
export const role = z.enum(["host", "read", "write"]);
export const ticket = z.strictObject({
  format: z.literal("oscilla-space-ticket-1"), role, secret: ref.startsWith("key_"),
  cert: z.string().regex(/^[\w-]{300,2048}$/), port: z.int().min(1).max(65535), expires: z.int().positive(),
});
export type Ticket = z.infer<typeof ticket>;
const max = 128 * 1024;

// Bounded frames in both directions. Stop reading while a client request is
// being served. No activity log or queue to replay when a room goes away.
async function* frames(socket: TLSSocket) {
  let tail: Buffer = Buffer.alloc(0);
  for await (const chunk of socket) {
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
      requireThat(tail.length + part.length <= max, "LIMIT");
      tail = Buffer.concat([tail, part]);
      if (end < 0) break;
      const message: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(tail));
      tail = Buffer.alloc(0);
      offset = end + 1;
      yield message;
    }
  }
}

export class Link {
  private readonly incoming: AsyncGenerator<unknown>;
  constructor(readonly socket: TLSSocket) {
    socket.on("error", () => socket.destroy());
    this.incoming = frames(socket);
  }
  send(data: unknown) {
    requireThat(!this.socket.destroyed && this.socket.writable, "OFFLINE");
    const body = JSON.stringify(data);
    requireThat(Buffer.byteLength(body) <= max && this.socket.writableLength <= max, "LIMIT");
    this.socket.write(body + "\n");
  }
  async receive(timeout?: number) {
    const timer = timeout && setTimeout(() => this.close(), timeout);
    try {
      const msg = await this.incoming.next();
      requireThat(!msg.done, "OFFLINE");
      return msg.value;
    } catch { throw new HabitatError("OFFLINE"); }
    finally { if (timer) clearTimeout(timer); }
  }
  close() { this.socket.destroy(); }
}

export async function dial(input: unknown, host: boolean) {
  const auth = parse(ticket, input);
  requireThat((auth.role === "host") === host && auth.expires > Date.now(), "DENIED");
  const pinned = new X509Certificate(Buffer.from(auth.cert, "base64url"));
  const raw = tcp({ host: loopback, family: 4, port: auth.port });
  const socket = connect({ socket: raw, host: loopback, minVersion: "TLSv1.3", rejectUnauthorized: true,
    ca: pinned.toString(), checkServerIdentity: (_, cert) => checkServerIdentity(loopback, cert) });
  const link = new Link(socket);
  try {
    await once(socket, "secureConnect", { signal: AbortSignal.timeout(5000) });
    requireThat(socket.authorized && socket.getProtocol() === "TLSv1.3" &&
      socket.getPeerCertificate().raw.equals(pinned.raw), "DENIED");
    const nonce = parse(ref.startsWith("nonce_"), await link.receive(5000));
    return { auth, link, nonce };
  } catch {
    link.close();
    raw.destroy();
    throw new HabitatError("OFFLINE");
  }
}
