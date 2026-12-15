import { randomInt, X509Certificate } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import { createServer } from "node:tls";
import { setImmediate as nextTurn } from "node:timers/promises";
import { z } from "zod";
import { HabitatError, id, parse, ref, requireThat } from "../../src/habitat/common.js";
import { certificate } from "../tls.js";
import { verifyHost, type Space } from "./space.js";
import { dial, Link, loopback, role, type Ticket } from "./transport.js";
import { failure, packet, query, tools, verifyReply, type Action, type Query, type Reply } from "./protocol.js";
import { Room, Visit, visitorWaitMs } from "./route.js";

const hello = z.strictObject({ role, secret: ref.startsWith("key_"), identity: z.unknown().optional() });
const permission = z.enum(["READY", "CONFLICT", "DENIED", "BUSY"]);

function listing(rooms: Map<string, Room>, filter: Extract<Query, { action: "discover" }>) {
  const items = [...rooms.values()].filter(s => s.online).map(s => s.card)
    .filter(c => (!filter.space || c.space === filter.space) && (!filter.topic || c.topic === filter.topic));
  return { action: "discover", items: filter.random && items.length ? [items[randomInt(items.length)]] : items };
}

export async function startHub() {
  const { key, cert } = certificate(loopback);
  const connections = new Set<Socket>();
  const rooms = new Map<string, Room>();
  const server = createServer({ key, cert: new X509Certificate(Buffer.from(cert, "base64url")).toString(),
    minVersion: "TLSv1.3", handshakeTimeout: 4000 }, socket => {
    const link = new Link(socket);
    void accept(link).catch(() => link.close());
  });
  server.maxConnections = 32;
  server.on("connection", socket => {
    connections.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => connections.delete(socket));
  });
  server.listen(0, loopback);
  await once(server, "listening");
  const bound = server.address();
  requireThat(bound && typeof bound !== "string", "OFFLINE");
  const expires = Date.now() + 30 * 60_000;
  const issue = (type: Ticket["role"]): Ticket => ({
    format: "oscilla-space-ticket-1", role: type, cert, port: bound.port, secret: id("key"), expires,
  });
  const tickets = { host: issue("host"), read: issue("read"), write: issue("write") };

  async function accept(link: Link) {
    const nonce = id("nonce");
    link.send(nonce);
    const auth = parse(hello, await link.receive(5000));
    if (Date.now() >= expires || auth.secret !== tickets[auth.role].secret) return link.socket.end('"DENIED"\n');
    if (auth.role === "host") {
      const info = verifyHost(nonce, auth.identity);
      if (rooms.has(info.space)) return link.socket.end('"CONFLICT"\n');
      if (rooms.size >= 12) return link.socket.end('"BUSY"\n');
      const room = new Room(info, link);
      rooms.set(info.space, room);
      try { await room.serve(); }
      finally { rooms.delete(info.space); }
      return;
    }
    const visit = new Visit(rooms, auth.role, expires);
    link.send("READY");
    try {
      while (Date.now() < expires) {
        const data = await link.receive();
        requireThat(Date.now() < expires, "DENIED");
        try {
          const request = parse(query, data);
          const result = request.action === "discover" ? listing(rooms, request) : await visit.send(request);
          link.send({ result });
        } catch (error) { link.send(failure(error)); }
      }
    } finally { visit.close(); link.close(); }
  }

  const timer = setTimeout(() => { void close(); }, expires - Date.now());
  const stopped = once(server, "close").then(() => {});
  async function close() {
    clearTimeout(timer);
    if (server.listening) server.close();
    for (const socket of connections) socket.destroy();
    await stopped;
  }
  return { tickets, close, stopped };
}

async function connect(input: Ticket, space?: Space) {
  const { auth, link, nonce } = await dial(input, !!space);
  try {
    link.send({ role: auth.role, secret: auth.secret, identity: space?.register(nonce) });
    const result = parse(permission, await link.receive(5000));
    if (result !== "READY") throw new HabitatError(result);
    return link;
  } catch (error) { link.close(); throw error; }
}

export async function hostSpace(space: Space, input: Ticket) {
  const link = await connect(input, space);
  const timer = setTimeout(() => link.close(), Math.max(1, Math.min(space.expires, input.expires) - Date.now()));
  const visitors = new Set<string>();
  async function serve() {
    try {
      while (!link.socket.destroyed) {
        const task = parse(packet, await link.receive());
        requireThat(Date.now() < input.expires, "DENIED");
        if ("drop" in task) {
          space.end(task.drop);
          visitors.delete(task.drop);
          continue;
        }
        const { id, access, connection, request } = task;
        try {
          const result = space.visit(connection, access, request);
          if (request.action === "enter") visitors.add(connection);
          if (request.action === "leave") visitors.delete(connection);
          link.send({ id, reply: { result } });
        } catch (error) {
          const reply = request.action === "remember" && !(error instanceof HabitatError)
            ? { error: "CHECK_RESULT" } : failure(error);
          link.send({ id, reply });
        }
        // Let TLS flush before the next buffered frame starts a synchronous transaction.
        await nextTurn();
      }
    } finally {
      for (const connection of visitors) space.end(connection);
      clearTimeout(timer);
      link.close();
    }
  }
  const stopped = serve().catch(() => {});
  return { stopped, async close() { link.close(); await stopped; } };
}

export async function connectVisitor(input: Ticket) {
  const link = await connect(input);
  let busy = false;
  return {
    async call<K extends Action>(action: K, data: unknown = {}): Promise<Extract<Reply, { action: K }>> {
      requireThat(!busy, "BUSY");
      requireThat(Object.hasOwn(tools, action), "INVALID");
      const fields = parse(tools[action as Action], data);
      const request = parse(query, { ...fields, action,
        ...(action === "remember" && !Object.hasOwn(fields, "operation_id") ? { operation_id: id("op") } : {}) });
      busy = true;
      try {
        link.send(request);
        let raw;
        try { raw = await link.receive(visitorWaitMs); }
        catch {
          link.close();
          throw new HabitatError(action === "remember" ? "CHECK_RESULT" : "OFFLINE");
        }
        return verifyReply(request, raw) as Extract<Reply, { action: K }>;
      } finally { busy = false; }
    },
    close() { link.close(); },
  };
}
