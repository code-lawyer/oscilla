import fs from "node:fs";
import { z } from "zod";
import { check, maxCopy } from "../wire.js";

export const maxContributors = 5;

// Charge before I/O, including failed handshakes and interrupted processes.
// One final block of the daily allowance is for a revocation receipt.
export const block = 32 * 1024;
export const windowsBudget = z.strictObject({
  cpuPercent: z.int().min(1).max(100).default(25),
  memoryMiB: z.int().min(256).max(2048).default(384),
  idleSeconds: z.int().min(0).max(86400).default(0),
});
export type WindowsBudget = z.infer<typeof windowsBudget>;
export const policy = z.strictObject({
  windows: windowsBudget.optional(),
  windowUTC: z.union([z.literal("all"), z.string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/)
    .refine(s => s.slice(0, 5) !== s.slice(6))]).default("all"),
  copyBytes: z.int().min(1).max(maxCopy).default(maxCopy),
  reserveMiB: z.int().min(32).max(1_048_576).default(32),
  dailyKiB: z.int().min(128).max(1024 * 1024).default(1024),
});
export type Limits = z.infer<typeof policy>;
export function inWindow(limits: Limits) {
  if (limits.windowUTC === "all") return true;
  const [start, end] = limits.windowUTC.split("-");
  const current = new Date(Date.now()).toISOString().slice(11, 16);
  return start < end ? current >= start && current < end : current >= start || current < end;
}
export function room(home: string, limits: Limits, bytes: number) {
  check(bytes <= limits.copyBytes, "COPY_LIMIT");
  const { bavail, bsize } = fs.statfsSync(home);
  // Retain a separate 1 MiB margin for the bounded state DB and rollback journal.
  check(bavail * bsize >= (limits.reserveMiB + 1) * 1024 * 1024 + bytes, "DISK_LOW");
}
export interface Usage {
  day: string;
  attempts: number;
  sentBytes: number;
  receivedBytes: number;
}
interface Meter { limits: Limits; usage: Usage }
export function emptyUsage(): Usage {
  return { day: new Date(Date.now()).toISOString().slice(0, 10), attempts: 0, sentBytes: 0, receivedBytes: 0 };
}
export function traffic(meter: Meter) {
  const current = emptyUsage();
  const usage = current.day > meter.usage.day ? current : meter.usage;
  const chargedBytes = usage.attempts * block;
  const remainingBytes = Math.max(0, meter.limits.dailyKiB * 1024 - chargedBytes);
  return { ...usage, chargedBytes, remainingBytes, dataRemainingBytes: Math.max(0, remainingBytes - block) };
}
export function reserve(meter: Meter, exit = false) {
  const current = emptyUsage();
  check(current.day >= meter.usage.day, "CLOCK_BACKWARD");
  if (current.day > meter.usage.day) meter.usage = current;
  const budget = traffic(meter);
  check((exit ? budget.remainingBytes : budget.dataRemainingBytes) >= block, "DAILY_LIMIT");
  meter.usage.attempts++;
  return current.day;
}
export function count(meter: Meter, day: string, sent: number, received: number) {
  if (meter.usage.day !== day) return;
  meter.usage.sentBytes += sent;
  meter.usage.receivedBytes += received;
}
