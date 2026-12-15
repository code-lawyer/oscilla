import { HabitatError, id, parse, requireThat } from "../../src/habitat/common.js";
import type { Access, Card } from "./space.js";
import { returned, verifyReply, type Reply, type Request } from "./protocol.js";
import type { Link } from "./transport.js";

// A host processes several visitors on a single serial connection. Distinguish a
// stalled host from one that is returning earlier visitors' replies. A matching
// reply resets the idle period but never a request's absolute deadline.
const stallMs = 5000;
const requestMs = 15000;
export const visitorWaitMs = requestMs + 2000;

// Only unanswered calls live here. A transport loss after dispatch cannot say
// whether the host committed a write. Neither end may retry it automatically.
export class Room {
  private readonly waiting = new Map<string, (reply?: unknown) => void>();
  private stall?: NodeJS.Timeout;
  constructor(readonly card: Card, private readonly link: Link) {}

  private trackProgress() {
    clearTimeout(this.stall);
    this.stall = this.waiting.size && this.online ? setTimeout(() => this.link.close(), stallMs) : undefined;
  }

  get online() { return !this.link.socket.destroyed; }

  async serve() {
    try {
      this.link.send("READY");
      while (this.online) {
        const { id, reply } = parse(returned, await this.link.receive());
        const complete = this.waiting.get(id);
        requireThat(complete, "INVALID");
        complete(reply);
        this.trackProgress();
      }
    } finally {
      this.link.close();
      clearTimeout(this.stall);
      for (const complete of this.waiting.values()) complete();
    }
  }

  drop(connection: string) {
    if (!this.online) return;
    try { this.link.send({ drop: connection }); } catch { this.link.close(); }
  }

  forward(connection: string, access: Access, request: Request) {
    requireThat(this.online, "OFFLINE");
    requireThat(this.waiting.size < 16, "BUSY");
    const key = id("op");
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => this.link.close(), requestMs);
      const complete = (reply?: unknown) => {
        clearTimeout(timer);
        this.waiting.delete(key);
        if (reply === undefined) return reject(new HabitatError(request.action === "remember" ? "CHECK_RESULT" : "OFFLINE"));
        try { resolve(verifyReply(request, reply)); } catch (error) { reject(error); }
      };
      this.waiting.set(key, complete);
      if (this.waiting.size === 1) this.trackProgress();
      try { this.link.send({ id: key, connection, access, request }); }
      catch (error) {
        clearTimeout(timer);
        this.waiting.delete(key);
        if (!this.waiting.size) clearTimeout(this.stall);
        reject(error);
      }
    });
  }
}

// A visit is bound to one live socket, never just the stable room address.
// A reconnect to the same address therefore requires a fresh entry.
export class Visit {
  private active?: { room: Room; expires: number; connection: string };
  constructor(private readonly rooms: Map<string, Room>, private readonly access: Access,
              private readonly closesAt: number) {}
  close() {
    const active = this.active;
    this.active = undefined;
    active?.room.drop(active.connection);
  }

  async send(request: Request) {
    if (this.active && (!this.active.room.online || this.active.expires <= Date.now())) this.close();
    const room = this.rooms.get(request.space);
    requireThat(room?.online, "OFFLINE");
    if (request.action === "enter") {
      requireThat(!this.active, "CONFLICT");
      const connection = id("route");
      try {
        const result = await room.forward(connection, this.access, request);
        requireThat(result.action === "enter" && (result.access === "read" ||
          (room.card.writable && this.access === "write")), "DENIED");
        const expires = Math.min(this.closesAt, result.expires);
        requireThat(expires > Date.now(), "DENIED");
        this.active = { room, connection, expires };
        return { ...result, expires };
      } catch (error) { room.drop(connection); throw error; }
    }
    requireThat(this.active?.room === room, "DENIED");
    if (request.action === "remember") requireThat(room.card.writable && this.access === "write", "DENIED");
    const result = await room.forward(this.active.connection, this.access, request);
    if (request.action === "leave") this.active = undefined;
    return result;
  }
}
