import { isPrivateOrReservedIp, peerJson, peerLookup, type PeerResolver } from "./peer-http.js";
import net from "node:net";
import { z } from "zod";
import { normalizeUrl, type OscillaConfig } from "./config.js";
import type { OscillaStore } from "./db.js";
import { RemoteTraceSchema, type PeerRecord } from "./types.js";

export interface PeerSyncSummary {
  url: string;
  ok: boolean;
  node_id?: string;
  inserted: number;
  updated: number;
  error?: string;
}

export { isPrivateOrReservedIp };

const nodeId = z.string().min(1).max(80).refine(id => id === id.trim());
const handshake = z.object({
  node_id: nodeId, node_name: z.string().optional(), protocol_version: z.string().optional(),
});
const feed = z.object({
  node_id: nodeId.optional(), count: z.int().nonnegative().optional(), traces: z.array(z.unknown()),
  cursor: z.string().max(40).refine(s => Number.isFinite(Date.parse(s))).nullish(),
  next_seq: z.int().nonnegative().nullish(),
});

// Validate the entire page before importing even its first row. A filtered
// sequence can have gaps, but no cursor may skip beyond the last supplied row.
function checkPage(raw: unknown, id: string, after: number, limit: number) {
  const result = feed.safeParse(raw);
  if (!result.success) throw new Error("Invalid federation page.");
  const page = result.data;
  if (page.node_id !== undefined && page.node_id !== id) throw new Error("Feed node_id differs from handshake.");
  if (page.traces.length > limit || (page.count !== undefined && page.count !== page.traces.length)) {
    throw new Error("Unexpected federation page size.");
  }
  let sequence = after;
  for (const row of page.traces) {
    const seq = (row as { sync_seq?: unknown } | null)?.sync_seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= sequence) {
      throw new Error("Invalid federation row sequence.");
    }
    sequence = seq;
  }
  if (page.next_seq != null && page.next_seq !== sequence) throw new Error("Inconsistent federation next_seq.");
  return { ...page, sequence };
}

export class FederationManager {
  private readonly store: OscillaStore;
  private readonly config: OscillaConfig;
  private timer: NodeJS.Timeout | null = null;
  private syncing = false;

  constructor(store: OscillaStore, config: OscillaConfig, private readonly resolver?: PeerResolver) {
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
      if (parsed.username || parsed.password || parsed.href.includes("?") || parsed.href.includes("#") ||
          normalizeUrl(parsed.href) === normalizeUrl(new URL(this.config.publicUrl).href)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async prepare(rawUrl: string) {
    const url = normalizeUrl(rawUrl);
    if (!this.isValidPeerUrlSyntax(url)) throw new Error("Invalid peer URL.");
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    const allowPrivate = this.config.allowPrivatePeers;
    if (!allowPrivate && /(^|\.)(localhost|local|internal)\.?$/i.test(host)) {
      throw new Error("Private/local peer hostnames are blocked (SSRF protection).");
    }
    const lookup = await peerLookup(host, ip => !allowPrivate && isPrivateOrReservedIp(ip), this.resolver);
    return { url, lookup };
  }

  async assertSafePeerUrl(rawUrl: string): Promise<string> {
    return (await this.prepare(rawUrl)).url;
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
    const { url, lookup } = await this.prepare(rawUrl);
    return this.syncPeer(this.store.upsertPeer(url), lookup);
  }

  private async syncPeer(peer: PeerRecord, prepared?: net.LookupFunction): Promise<PeerSyncSummary> {
    try {
      const lookup = prepared ?? (await this.prepare(peer.url)).lookup;
      const info = handshake.safeParse(await peerJson(new URL(peer.url + "/federation/node"), lookup, "node"));
      if (!info.success) throw new Error("Invalid peer handshake or missing node_id.");
      const nodeInfo = info.data;

      if (nodeInfo.protocol_version && !String(nodeInfo.protocol_version).startsWith("0.")) {
        throw new Error(`Incompatible remote protocol_version: ${nodeInfo.protocol_version}`);
      }

      if (nodeInfo.node_id === this.config.nodeId) {
        throw new Error("Peer reports the same node_id as this node (loop prevented).");
      }
      if (peer.node_id && peer.node_id !== nodeInfo.node_id) {
        throw new Error("Peer node_id changed. Verify the replacement before resetting peer state.");
      }
      if (!peer.node_id && (peer.last_sync_seq || peer.last_cursor)) {
        throw new Error("Peer cursor has no verified node_id. Verify the peer before resetting peer state.");
      }

      const limit = Math.min(200, this.config.maxTracesPerPeerSync);
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("Invalid peer sync limit.");
      const feedUrl = new URL(`${peer.url}/federation/feed`);
      feedUrl.searchParams.set("after_seq", String(peer.last_sync_seq ?? 0));
      if (peer.last_cursor) {
        feedUrl.searchParams.set("since", peer.last_cursor);
      }
      feedUrl.searchParams.set("limit", String(limit));
      const feedPayload = checkPage(await peerJson(feedUrl, lookup, "feed"),
        nodeInfo.node_id, peer.last_sync_seq, limit);
      // A manual pull may have completed while a scheduled request was in flight.
      const current = this.store.upsertPeer(peer.url);
      if (current.node_id !== peer.node_id || current.last_sync_seq !== peer.last_sync_seq ||
          current.last_cursor !== peer.last_cursor) throw new Error("Peer changed during sync. Retry with fresh state.");

      let inserted = 0;
      let updated = 0;
      let newestCursor = peer.last_cursor;

      for (const item of feedPayload.traces) {
        const parsed = RemoteTraceSchema.safeParse(item);
        if (!parsed.success) continue;
        const outcome = this.store.mergeRemoteTrace(parsed.data, peer.url);
        if (outcome === "inserted") inserted += 1;
        if (outcome === "updated") updated += 1;
        if (!newestCursor || parsed.data.last_active_at > newestCursor) {
          newestCursor = parsed.data.last_active_at;
        }
      }
      if (feedPayload.traces.length && feedPayload.cursor && (!newestCursor || feedPayload.cursor > newestCursor)) {
        newestCursor = feedPayload.cursor;
      }

      this.store.updatePeerSyncResult(peer.url, {
        nodeId: nodeInfo.node_id,
        nodeName: nodeInfo.node_name ?? null,
        status: "healthy",
        lastCursor: newestCursor,
        lastSyncSeq: feedPayload.sequence,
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
