import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export type Failure =
  | "DENIED" | "INVALID" | "UNAVAILABLE" | "CONFLICT" | "QUOTA"
  | "OFFLINE" | "CHECK_RESULT" | "BUSY" | "LIMIT" | "DISPUTED" | "STOPPED";

export class HabitatError extends Error {
  constructor(public readonly code: Failure) {
    super(code);
  }
}

export function requireThat(value: unknown, code: Failure): asserts value {
  if (!value) throw new HabitatError(code);
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  requireThat(result.success, "INVALID");
  return result.data;
}

export function id(prefix: string): string {
  return prefix + "_" + randomBytes(18).toString("base64url");
}

export function digest(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("base64url");
}

export const textValue = z.string().refine(v => !/[\0\p{Cs}]/u.test(v));
export const label = z.string().normalize("NFC").trim().min(1).max(120)
  .refine(v => !/[/\\\p{Cc}\p{Cf}\p{Cs}]/u.test(v) && v !== "." && v !== "..");
export const ref = z.string().regex(/^[a-z]+_[\w-]{24}$/);
export const writer = z.enum(["agent", "control", "legacy"]);
export const assessmentState = z.enum(["unreviewed", "hypothesis", "fiction", "disputed", "checked"]);
export const minutes = z.number().int().min(1).max(60);

export type Session = {
  space: string;
  owner: string;
  // A public-to-this-space pseudonym, unrelated to the bearer token.
  visitId: string;
  // Successful material reads in this grant only. Never stored or delegated.
  seen: Map<string, { entry_id: string; head: string }>;
  expires: number;
  parentToken?: string;
  historyStart?: { entry_id: string; revision: string; head: string };
  cursorKey: Buffer;
  role: "control" | "read" | "write";
};
