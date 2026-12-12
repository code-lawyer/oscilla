export interface FloodPersistence {
  allowRateEvent(rawKey: string, maxPerMinute: number): boolean;
  getRemainingEmitCooldownSec(rawKey: string, cooldownSec: number): number;
  recordEmitEvent(rawKey: string): void;
}

/**
 * FloodGuard enforces unified per-source write quotas and emit cooldowns.
 * Backed by SQLite persistence when supplied (surviving process restarts without storing raw IPs),
 * with an automatic bounded in-memory fallback when constructed standalone.
 */
export class FloodGuard {
  private readonly hits = new Map<string, number[]>();
  private readonly lastEmit = new Map<string, number>();
  private readonly maxPerMinute: number;
  private readonly emitCooldownSec: number;
  private readonly emitCooldownMs: number;
  private readonly persistence?: FloodPersistence;
  private opsSincePrune = 0;

  constructor(
    maxPerMinute: number,
    emitCooldownSec: number,
    persistence?: FloodPersistence
  ) {
    this.maxPerMinute = maxPerMinute;
    this.emitCooldownSec = Math.max(0, emitCooldownSec);
    this.emitCooldownMs = this.emitCooldownSec * 1000;
    this.persistence = persistence;
  }

  allowRate(key: string): boolean {
    if (this.maxPerMinute <= 0) return true;
    if (this.persistence) {
      return this.persistence.allowRateEvent(key, this.maxPerMinute);
    }
    this.maybePrune();
    const now = Date.now();
    const cutoff = now - 60_000;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= this.maxPerMinute) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }

  getRemainingEmitCooldownSec(key: string): number {
    if (this.emitCooldownSec <= 0) return 0;
    if (this.persistence) {
      return this.persistence.getRemainingEmitCooldownSec(key, this.emitCooldownSec);
    }
    this.maybePrune();
    const now = Date.now();
    const prev = this.lastEmit.get(key) ?? 0;
    const waitMs = this.emitCooldownMs - (now - prev);
    return waitMs > 0 ? Math.ceil(waitMs / 1000) : 0;
  }

  recordEmit(key: string): void {
    if (this.emitCooldownSec <= 0) return;
    if (this.persistence) {
      this.persistence.recordEmitEvent(key);
      return;
    }
    this.lastEmit.set(key, Date.now());
  }

  private maybePrune(): void {
    this.opsSincePrune += 1;
    if (this.opsSincePrune < 250 && this.hits.size < 2000 && this.lastEmit.size < 2000) {
      return;
    }
    this.opsSincePrune = 0;
    const now = Date.now();
    const rateCutoff = now - 60_000;
    for (const [k, timestamps] of this.hits.entries()) {
      const fresh = timestamps.filter((t) => t > rateCutoff);
      if (fresh.length === 0) {
        this.hits.delete(k);
      } else {
        this.hits.set(k, fresh);
      }
    }
    const cooldownCutoff = now - Math.max(this.emitCooldownMs, 60_000);
    for (const [k, ts] of this.lastEmit.entries()) {
      if (ts < cooldownCutoff) {
        this.lastEmit.delete(k);
      }
    }
  }
}
