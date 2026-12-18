import { randomInt } from "node:crypto";
import { z } from "zod";
import { HabitatError, parse, requireThat } from "../../src/habitat/common.js";
import { Space, inputs, type Access } from "../spaces/space.js";
import { query, verifyReply } from "../spaces/protocol.js";
import { authorize, issue, lifetime, nonce, open, seal } from "../../web/lib/grants.mjs";
import type { Pilot } from "./identity.js";

type Grant = { id: string; role: Access; end: number };
type Guest = {
  grant: Grant; slot: string; revoked?: boolean; space?: string;
  proof?: { value: string; space: string; until: number };
};
const message = z.strictObject({
  action: z.string(), args: z.record(z.string(), z.unknown()), proof: z.string().optional(),
});
export type Invite = { origin: string; token: string; role: Access; expires: number };
export type AssignedInvite = Invite & { slot: string };

// One launch, one isolated set of invitations. No network listener or filesystem paths in requests.
export class Desk {
  readonly expires = Date.now() + lifetime;
  readonly host: string;
  private readonly round = nonce();
  private readonly issued = new Map<string, AssignedInvite>();
  get invites() { return [...this.issued.values()]; }
  private readonly visitors = new Map<string, Guest>();
  private readonly rooms = new Map<string, Space>();
  private readonly seen = new Map<string, number>();
  private closed = false;

  constructor(private readonly pilot: Pilot, private readonly writable: boolean) {
    this.host = issue(pilot.privateKey, "host", this.round, this.expires, pilot.origin);
    this.invite("read");
    if (writable) this.invite("write");
    try { this.enable(0); this.enable(1); }
    catch (e) { this.close(); throw e; }
  }

  invite(role: Access): AssignedInvite {
    requireThat(!this.closed && Date.now() < this.expires &&
      (role === "read" || (role === "write" && this.writable)), "DENIED");
    // Keep revoked slots for the round. Never reuse a label or inherit a visit.
    requireThat(this.visitors.size < 16, "LIMIT");
    const count = [...this.visitors.values()].filter(g => g.grant.role === role).length;
    const slot = role + "-" + (count + 1);
    const { privateKey, issuer, origin } = this.pilot;
    const token = issue(privateKey, role, this.round, this.expires, origin);
    const grant: Grant = authorize(token, issuer, origin, "guest");
    this.visitors.set(grant.id, { grant, slot });
    const invite = { origin, role, token, expires: this.expires, slot };
    this.issued.set(slot, invite);
    return invite;
  }

  enable(index: number) {
    const entry = this.pilot.entries[index];
    requireThat(!this.closed && Date.now() < this.expires && entry && !this.rooms.has(entry.space), "CONFLICT");
    const room = Space.open(entry.path, this.writable);
    if (room.card.space !== entry.space) {
      room.close();
      throw new HabitatError("DENIED");
    }
    this.rooms.set(entry.space, room);
  }

  private release(guest: Guest) {
    if (guest.space) this.rooms.get(guest.space)?.end(guest.grant.id);
    guest.space = undefined;
    guest.proof = undefined;
  }

  disable(index: number) {
    const id = this.pilot.entries[index]?.space;
    const room = this.rooms.get(id);
    requireThat(room, "UNAVAILABLE");
    for (const guest of this.visitors.values()) if (guest.space === id) this.release(guest);
    this.rooms.delete(id);
    room.close();
  }

  revoke(target: string) {
    const guests = [...this.visitors.values()].filter(g =>
      !g.revoked && (g.grant.role === target || g.slot === target));
    requireThat(guests.length, "DENIED");
    for (const guest of guests) guest.revoked = true;
    for (const guest of guests) {
      this.release(guest);
      this.issued.delete(guest.slot);
    }
    return guests.map(g => g.slot);
  }

  status() {
    return this.pilot.entries.map(({ space }, i) => ({
      slot: i ? "b" : "a", space, online: this.rooms.has(space), ...this.rooms.get(space)?.status(),
    }));
  }

  close() {
    this.closed = true;
    for (const room of this.rooms.values()) room.close();
    this.rooms.clear();
    this.visitors.clear();
    this.issued.clear();
    this.seen.clear();
  }

  private execute(guest: Guest, value: unknown) {
    requireThat(!guest.revoked, "DENIED");
    const { role, id } = guest.grant;
    const { action, args, proof } = parse(message, value);
    requireThat(!Object.hasOwn(args, "action") && (action === "remember" || !proof), "INVALID");
    if (action === "prepare") {
      const { space } = parse(inputs.enter, args);
      requireThat(role === "write" && guest.space === space && this.rooms.get(space)?.card.writable, "DENIED");
      guest.proof = { value: nonce(), space, until: Math.min(this.expires, Date.now() + 8_000) };
      return { proof: guest.proof.value };
    }
    const request = parse(query, { ...args, action });
    if (request.action === "discover") {
      const items = [...this.rooms.values()].map(r => ({ ...r.card, writable: role === "write" && r.card.writable }))
        .filter(c => (!request.space || request.space === c.space) && (!request.topic || request.topic === c.topic));
      return verifyReply(request, { result: { action, items: request.random && items.length ? [items[randomInt(items.length)]] : items } });
    }
    const room = this.rooms.get(request.space);
    requireThat(room, "OFFLINE");
    if (request.action === "enter") requireThat(!guest.space, "CONFLICT");
    else requireThat(guest.space === request.space, "DENIED");
    if (request.action === "remember") {
      const current = guest.proof;
      guest.proof = undefined;
      requireThat(role === "write" && current && current.space === request.space &&
        current.value === proof && Date.now() < current.until, "DENIED");
    }
    const result = verifyReply(request, { result: room.visit(id, role, request) });
    if (result.action === "enter") {
      guest.space = result.space;
      result.expires = Math.min(result.expires, this.expires);
    } else if (result.action === "leave") this.release(guest);
    return result;
  }

  handle(envelope: unknown) {
    const now = Date.now();
    if (this.closed || now >= this.expires || !envelope || typeof envelope !== "object") return null;
    const { guest: key, id, until } = envelope as { guest: string; id: string; until: number };
    const guest = this.visitors.get(key);
    if (!guest || this.seen.has(id)) return null;
    let input;
    try { input = open(guest.grant, envelope, "in", now); }
    catch { return null; }
    for (const [key, deadline] of this.seen) if (now >= deadline) this.seen.delete(key);
    if (this.seen.size >= 128) return null;
    this.seen.set(id, until);
    let result;
    try { result = this.execute(guest, input); }
    catch (e) {
      result = { error: e instanceof HabitatError ? e.code : input?.action === "remember" ? "CHECK_RESULT" : "UNAVAILABLE" };
    }
    if (Date.now() >= until) return null;
    // Encoding rechecks the deadline. A missing receipt is local to this request:
    // execute() may already have committed, so never retry it or report a failed save.
    try { return seal(guest.grant, id, "out", until, result); }
    catch { return null; }
  }
}
