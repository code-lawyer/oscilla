import { lookup } from "node:dns/promises";
import net from "node:net";
import { normalizeUrl, type OscillaConfig } from "./config.js";
import type { OscillaStore } from "./db.js";
import { RemoteTraceSchema, type PeerRecord } from "./types.js";

const MAX_REMOTE_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap

export interface PeerSyncSummary {
  url: string;
  ok: boolean;
  node_id?: string;
  inserted: number;
  updated: number;
  error?: string;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, "");
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    const lower = clean.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
    if (
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb")
    ) {
      return true; // link-local fe80::/10
    }
    return false;
  }
  return true;
}

async function readJsonWithByteLimit(res: Response, maxBytes: number): Promise<unknown> {
  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    throw new Error(`Remote response exceeds ${maxBytes} byte limit`);
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Remote response exceeds ${maxBytes} byte limit`);
    }
    return JSON.parse(text);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Remote response exceeds ${maxBytes} byte limit`);
    }
    chunks.push(value);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

export class FederationManager {
  private readonly store: OscillaStore;
  private readonly config: OscillaConfig;
  private timer: NodeJS.Timeout | null = null;
  private syncing = false;

  constructor(store: OscillaStore, config: OscillaConfig) {
    this.store = store;
    this.config = config;

    for (const peerUrl of config.peers) {
      if (this.isValidPeerUrlSyntax(peerUrl)) {
        this.store.upsertPeer(normalizeUrl(peerUrl));
      }
    }
  }

  isValidPeerUrlSyntax(rawUrl: string): boolean {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
      }
      if (normalizeUrl(rawUrl) === this.config.publicUrl) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async assertSafePeerUrl(rawUrl: string): Promise<string> {
    const normalized = normalizeUrl(rawUrl);
    if (!this.isValidPeerUrlSyntax(normalized)) {
      throw new Error("Invalid peer URL (must be http/https and cannot point to this node itself).");
    }

    if (this.config.allowPrivatePeers) {
      return normalized;
    }

    const parsed = new URL(normalized);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();

    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      throw new Error("Private/local peer hostnames are blocked (SSRF protection).");
    }

    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new Error(`Private/reserved peer IP is blocked (SSRF protection): ${host}`);
      }
      return normalized;
    }

    let records: Array<{ address: string }>;
    try {
      records = await lookup(host, { all: true });
    } catch {
      throw new Error(`Unable to resolve peer hostname: ${host}`);
    }

    if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
      throw new Error(`Peer hostname resolves to a private/reserved IP (SSRF protection): ${host}`);
    }

    return normalized;
  }

  addPeer(rawUrl: string): PeerRecord {
    const normalized = normalizeUrl(rawUrl);
    if (!this.isValidPeerUrlSyntax(normalized)) {
      throw new Error("Invalid peer URL (must be http/https and cannot point to this node itself).");
    }
    return this.store.upsertPeer(normalized);
  }

  async addPeerAsync(rawUrl: string): Promise<PeerRecord> {
    const safeUrl = await this.assertSafePeerUrl(rawUrl);
    return this.store.upsertPeer(safeUrl);
  }

  startLoop(): void {
    if (this.timer || this.config.syncIntervalMs <= 0) return;
    if (this.store.listPeers().length > 0) {
      setTimeout(() => {
        void this.syncAllPeers();
      }, 2000).unref();
    }

    this.timer = setInterval(() => {
      void this.syncAllPeers();
    }, this.config.syncIntervalMs);
    this.timer.unref();
  }

  stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncAllPeers(): Promise<PeerSyncSummary[]> {
    if (this.syncing) return [];
    this.syncing = true;
    try {
      const peers = this.store.listPeers();
      const results: PeerSyncSummary[] = [];
      for (const peer of peers) {
        results.push(await this.syncPeer(peer));
      }
      return results;
    } finally {
      this.syncing = false;
    }
  }

  async syncPeerByUrl(rawUrl: string): Promise<PeerSyncSummary> {
    const safeUrl = await this.assertSafePeerUrl(rawUrl);
    const peer = this.store.upsertPeer(safeUrl);
    return this.syncPeer(peer);
  }

  private async syncPeer(peer: PeerRecord): Promise<PeerSyncSummary> {
    try {
      await this.assertSafePeerUrl(peer.url);

      const nodeRes = await fetch(`${peer.url}/federation/node`, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });

      if (!nodeRes.ok) {
        throw new Error(`Node handshake failed (${nodeRes.status})`);
      }

      const nodeInfo = (await readJsonWithByteLimit(nodeRes, 256 * 1024)) as {
        node_id?: string;
        node_name?: string;
        protocol_version?: string;
      };

      if (nodeInfo.protocol_version && !String(nodeInfo.protocol_version).startsWith("0.")) {
        throw new Error(`Incompatible remote protocol_version: ${nodeInfo.protocol_version}`);
      }

      if (nodeInfo.node_id && nodeInfo.node_id === this.config.nodeId) {
        throw new Error("Peer reports the same node_id as this node (loop prevented).");
      }

      const feedUrl = new URL(`${peer.url}/federation/feed`);
      feedUrl.searchParams.set("after_seq", String(peer.last_sync_seq ?? 0));
      if (peer.last_cursor) {
        feedUrl.searchParams.set("since", peer.last_cursor);
      }
      feedUrl.searchParams.set("limit", String(this.config.maxTracesPerPeerSync));

      const feedRes = await fetch(feedUrl.toString(), {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });

      if (!feedRes.ok) {
        throw new Error(`Feed fetch failed (${feedRes.status})`);
      }

      const feedPayload = (await readJsonWithByteLimit(feedRes, MAX_REMOTE_RESPONSE_BYTES)) as {
        traces?: unknown[];
        cursor?: string | null;
        next_seq?: number | null;
      };

      const rawTraces = Array.isArray(feedPayload.traces)
        ? feedPayload.traces.slice(0, this.config.maxTracesPerPeerSync)
        : [];

      let inserted = 0;
      let updated = 0;
      let newestCursor = peer.last_cursor;
      let newestSeq = peer.last_sync_seq ?? 0;

      for (const item of rawTraces) {
        const parsed = RemoteTraceSchema.safeParse(item);
        if (!parsed.success) continue;
        const outcome = this.store.mergeRemoteTrace(parsed.data, peer.url);
        if (outcome === "inserted") inserted += 1;
        if (outcome === "updated") updated += 1;
        if (!newestCursor || parsed.data.last_active_at > newestCursor) {
          newestCursor = parsed.data.last_active_at;
        }
        const itemSeq = (item as { sync_seq?: unknown }).sync_seq;
        if (typeof itemSeq === "number" && Number.isFinite(itemSeq) && itemSeq > newestSeq) {
          newestSeq = itemSeq;
        }
      }

      if (typeof feedPayload.next_seq === "number" && feedPayload.next_seq > newestSeq) {
        newestSeq = feedPayload.next_seq;
      }
      if (feedPayload.cursor && (!newestCursor || feedPayload.cursor > newestCursor)) {
        newestCursor = feedPayload.cursor;
      }

      this.store.updatePeerSyncResult(peer.url, {
        nodeId: nodeInfo.node_id ?? null,
        nodeName: nodeInfo.node_name ?? null,
        status: "healthy",
        lastCursor: newestCursor,
        lastSyncSeq: newestSeq,
        addedSyncedCount: inserted,
        lastError: null,
      });

      return {
        url: peer.url,
        ok: true,
        node_id: nodeInfo.node_id,
        inserted,
        updated,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.updatePeerSyncResult(peer.url, {
        status: "error",
        lastError: message,
      });
      return {
        url: peer.url,
        ok: false,
        inserted: 0,
        updated: 0,
        error: message,
      };
    }
  }
}
