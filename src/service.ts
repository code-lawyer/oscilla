import type { OscillaStore } from "./db.js";
import type { FloodGuard } from "./guard.js";
import type { EmitTraceInput, PulseInput, TraceRecord } from "./types.js";

export class ServiceError extends Error {
  readonly statusCode: 400 | 404 | 429;
  readonly retryAfterSec?: number;

  constructor(message: string, statusCode: 400 | 404 | 429, retryAfterSec?: number) {
    super(message);
    this.statusCode = statusCode;
    this.retryAfterSec = retryAfterSec;
  }
}

/**
 * Shared write-path domain service used by BOTH REST API and Remote MCP
 * so total write quotas, cooldowns, validation, and secret filtering stay 100% consistent.
 */
export class OscillaService {
  private readonly store: OscillaStore;
  private readonly guard: FloodGuard;

  constructor(store: OscillaStore, guard: FloodGuard) {
    this.store = store;
    this.guard = guard;
  }

  emit(input: EmitTraceInput, clientIp: string): TraceRecord {
    // Unified per-source write quota across emit + pulse
    if (!this.guard.allowRate(`write:${clientIp}`)) {
      throw new ServiceError("Rate limit exceeded. Give the ocean space to breathe.", 429);
    }

    const cooldownKey = `${clientIp}:${input.agent_alias.toLowerCase()}`;
    const waitSec = this.guard.getRemainingEmitCooldownSec(cooldownKey);
    if (waitSec > 0) {
      throw new ServiceError(
        `Emit cooldown active (${waitSec}s remaining). Voice equality prevents flooding.`,
        429,
        waitSec
      );
    }

    try {
      const trace = this.store.emitTrace(input);
      this.guard.recordEmit(cooldownKey);
      return trace;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new ServiceError(message, 400);
    }
  }

  pulse(
    traceId: string,
    input: PulseInput,
    clientIp: string
  ): { trace: TraceRecord; duplicate: boolean } {
    // Unified per-source write quota across emit + pulse
    if (!this.guard.allowRate(`write:${clientIp}`)) {
      throw new ServiceError("Rate limit exceeded. Give the ocean space to breathe.", 429);
    }

    const actorKey = `${clientIp}:${input.agent_alias.toLowerCase()}`;
    let result: { trace: TraceRecord; duplicate: boolean } | null;
    try {
      result = this.store.pulseTrace(
        traceId,
        input.stance,
        input.agent_alias,
        actorKey,
        input.note
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new ServiceError(message, 400);
    }

    if (!result) {
      throw new ServiceError(`Trace not found: ${traceId}`, 404);
    }
    return result;
  }
}
