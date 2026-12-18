import { z } from "zod";
import { HabitatError, label, ref, requireThat, textValue } from "../../src/habitat/common.js";
import { versionRef } from "../../src/habitat/memory.js";
import { address, card, command, inputs, readReceipt } from "./space.js";

const discover = z.strictObject({ space: address.optional(), topic: label.max(32).optional(), random: z.boolean().optional() });
export const tools = { discover, ...inputs, remember: inputs.remember.partial({ operation_id: true }) };
export type Action = keyof typeof tools;
export const query = z.union([discover.extend({ action: z.literal("discover") }), command]);
export type Query = z.output<typeof query>;
export type Request = z.output<typeof command>;

const items = z.array(z.strictObject({
  id: versionRef.shape.entry_id, head: versionRef.shape.revision, name: label, body_bytes: z.int().positive(),
  selection: z.enum(["recent", "older", "random"]),
})).max(8);
const access = z.enum(["read", "write"]);
const stay = ref.startsWith("stay_");
const replies = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("discover"), items: z.array(card).max(12) }),
  z.strictObject({ action: z.literal("enter"), space: address, visit_id: stay, expires: z.int().positive(),
    welcome: textValue.max(4096), access, items }),
  z.strictObject({ action: z.literal("guide"), space: address, items,
    topics: z.array(label.max(32)).max(16).optional(), more_topics: z.boolean().optional() }),
  z.strictObject({ action: z.literal("summaries"), space: address, next: z.string().max(100).nullable(),
    items: z.array(versionRef.extend({ name: label, body_visit: stay.nullable(), created: z.int().positive(),
      state: z.string().max(20), writer: z.string().max(20), interpretation: z.null(),
      excerpts: z.array(textValue.max(256)).max(3) })).max(8) }),
  versionRef.extend({ action: z.literal("read"), space: address, name: label, tags: z.array(label.max(32)).max(8),
    body: textValue.max(16 * 1024), body_visit: stay.nullable(), read_receipt: readReceipt,
    references: z.array(versionRef.nullable()).max(3) }),
  versionRef.extend({ action: z.literal("remember"), space: address, operation_id: inputs.remember.shape.operation_id, status: z.literal("saved") }),
  z.strictObject({ action: z.literal("leave"), space: address, status: z.literal("left") }),
]);
export type Reply = z.output<typeof replies>;
const errors = z.enum(["DENIED", "INVALID", "UNAVAILABLE", "CONFLICT", "QUOTA", "OFFLINE", "CHECK_RESULT", "BUSY", "LIMIT", "STOPPED"]);
export const envelope = z.union([z.strictObject({ result: replies }), z.strictObject({ error: errors })]);
export const route = ref.startsWith("route_");
export const packet = z.union([
  z.strictObject({ drop: route }),
  z.strictObject({ id: ref.startsWith("op_"), connection: route, access, request: command }),
]);
export const returned = z.strictObject({ id: ref.startsWith("op_"), reply: envelope });

export function failure(error: unknown) {
  return { error: error instanceof HabitatError ? error.code : "UNAVAILABLE" };
}

export function verifyReply(request: Query, data: unknown): Reply {
  const decoded = envelope.safeParse(data);
  const invalid = request.action === "remember" ? "CHECK_RESULT" : "INVALID";
  requireThat(decoded.success, invalid);
  const reply = decoded.data;
  if ("error" in reply) throw new HabitatError(reply.error);
  const value = reply.result;
  requireThat(request.action === value.action, invalid);
  if (request.action !== "discover") {
    requireThat(value.action !== "discover" && value.space === request.space, invalid);
    if (request.action === "remember") requireThat(value.action === "remember" &&
      value.operation_id === request.operation_id, "CHECK_RESULT");
    if (request.action === "read") requireThat(value.action === "read" &&
      value.entry_id === request.entry_id && value.revision === request.revision, "INVALID");
  }
  return value;
}
