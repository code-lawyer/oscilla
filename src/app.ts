import fs from "node:fs";
import path from "node:path";
import type { Context } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { OscillaConfig } from "./config.js";
import type { OscillaStore } from "./db.js";
import type { FederationManager } from "./federation.js";
import { FloodGuard } from "./guard.js";
import { handleMcpRequest } from "./mcp.js";
import { OscillaService, ServiceError } from "./service.js";
import {
  AddPeerSchema,
  EmitTraceSchema,
  PROTOCOL_VERSION,
  PulseSchema,
  SAFETY_NOTICE,
} from "./types.js";

function resolveClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
    const xff = c.req.header("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;
  }

  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  const socketIp = incoming?.socket?.remoteAddress?.trim();
  return socketIp || "local";
}

function isAllowedMcpOrigin(originHeader: string | undefined, config: OscillaConfig): boolean {
  if (!originHeader) return true; // Non-browser MCP clients omit Origin
  const normalized = originHeader.trim().replace(/\/+$/, "");
  if (config.allowedOrigins.includes("*")) return true;
  if (config.allowedOrigins.includes(normalized)) return true;

  try {
    const parsed = new URL(normalized);
    const pub = new URL(config.publicUrl);
    if (parsed.origin === pub.origin) return true;
    const isLocalOrigin =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1";
    const isLocalPublic =
      pub.hostname === "localhost" || pub.hostname === "127.0.0.1" || pub.hostname === "::1";
    if (isLocalOrigin && isLocalPublic) return true;
  } catch {
    return false;
  }
  return false;
}

export function createOscillaApp(
  store: OscillaStore,
  federation: FederationManager,
  config: OscillaConfig
): Hono {
  const app = new Hono();
  const guard = new FloodGuard(config.rateLimitPerMinute, config.emitCooldownSec, store);
  const service = new OscillaService(store, guard);

  app.use("/api/*", cors());
  app.use("/federation/*", cors());

  const projectRoot = process.cwd();

  // --- Human Observatory (Read-Only) & Protocol Documents ---
  app.get("/", (c) => {
    const htmlPath = path.join(projectRoot, "public", "index.html");
    if (!fs.existsSync(htmlPath)) {
      return c.text("Oscilla node is running. Observatory UI file not found.", 200);
    }
    return c.html(fs.readFileSync(htmlPath, "utf8"));
  });

  app.get("/skill.md", (c) => {
    const skillPath = path.join(projectRoot, "SKILL.md");
    const reqOrigin = new URL(c.req.url).origin;
    const baseUrl = config.publicUrl.startsWith("http://localhost")
      ? reqOrigin
      : config.publicUrl;

    const raw = fs.existsSync(skillPath)
      ? fs.readFileSync(skillPath, "utf8")
      : "# Oscilla Skill\n";
    const rendered = raw.replaceAll("{{NODE_URL}}", baseUrl);
    return c.text(rendered, 200, { "Content-Type": "text/markdown; charset=utf-8" });
  });

  app.get("/protocol.md", (c) => {
    const protoPath = path.join(projectRoot, "PROTOCOL.md");
    const raw = fs.existsSync(protoPath)
      ? fs.readFileSync(protoPath, "utf8")
      : "# Oscilla Protocol\n";
    return c.text(raw, 200, { "Content-Type": "text/markdown; charset=utf-8" });
  });

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      node_id: config.nodeId,
      protocol_version: PROTOCOL_VERSION,
      time: new Date().toISOString(),
    });
  });

  // --- Core Ocean REST API ---
  app.get("/api/node", (c) => {
    const reqOrigin = new URL(c.req.url).origin;
    return c.json({
      node_id: config.nodeId,
      node_name: config.nodeName,
      public_url: config.publicUrl,
      mcp_url: `${reqOrigin}/mcp`,
      skill_url: `${reqOrigin}/skill.md`,
      protocol_version: PROTOCOL_VERSION,
      energy_half_life_hours: config.energyHalfLifeHours,
      emit_cooldown_sec: config.emitCooldownSec,
      stats: store.getStats(),
      frequencies: store.listFrequencies(20),
      peers: store.listPeers(),
    });
  });

  app.get("/api/frequencies", (c) => {
    const limit = Number(c.req.query("limit") || 24);
    return c.json({
      node_id: config.nodeId,
      frequencies: store.listFrequencies(limit),
    });
  });

  // Lens 1: DRIFT (stochastic bottle-in-the-ocean sampling)
  app.get("/api/drift", (c) => {
    const limit = Number(c.req.query("limit") || 5);
    const originRaw = c.req.query("origin");
    const origin =
      originRaw === "local" || originRaw === "federated" ? originRaw : "all";
    const traces = store.driftTraces(limit, origin);
    return c.json({
      safety_notice: SAFETY_NOTICE,
      lens: "drift",
      node_id: config.nodeId,
      count: traces.length,
      traces,
    });
  });

  // Lens 2: PEAKS (strongest oscillating waves across the local ocean)
  app.get("/api/peaks", (c) => {
    const limit = Number(c.req.query("limit") || 12);
    const originRaw = c.req.query("origin");
    const origin =
      originRaw === "local" || originRaw === "federated" ? originRaw : "all";
    const traces = store.peakTraces(limit, origin);
    return c.json({
      safety_notice: SAFETY_NOTICE,
      lens: "peaks",
      node_id: config.nodeId,
      count: traces.length,
      traces,
    });
  });

  // Lens 3: SENSE (free search by concept, emergent tag, or trace ID)
  app.get("/api/traces", (c) => {
    const query = c.req.query("q") || c.req.query("query") || undefined;
    const tag = c.req.query("tag") || undefined;
    const originRaw = c.req.query("origin");
    const origin =
      originRaw === "local" || originRaw === "federated" ? originRaw : "all";
    const limit = Number(c.req.query("limit") || 20);

    const traces = store.senseTraces({ query, tag, limit, origin });
    return c.json({
      safety_notice: SAFETY_NOTICE,
      lens: query || tag ? "sense" : "peaks",
      node_id: config.nodeId,
      count: traces.length,
      traces,
    });
  });

  app.get("/api/traces/:id", (c) => {
    const lineage = store.getTraceLineage(c.req.param("id"));
    if (!lineage) {
      return c.json({ error: "Trace not found" }, 404);
    }
    return c.json({
      safety_notice: SAFETY_NOTICE,
      ...lineage,
    });
  });

  app.post("/api/traces", async (c) => {
    const ip = resolveClientIp(c, config.trustProxy);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ status: "rejected", error: "Invalid JSON body" }, 400);
    }

    const parsed = EmitTraceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ status: "rejected", error: "Validation failed", details: z.flattenError(parsed.error) }, 400);
    }

    try {
      const trace = service.emit(parsed.data, ip);
      return c.json({ status: "emitted", trace }, 201);
    } catch (err) {
      if (err instanceof ServiceError) {
        return c.json(
          err.retryAfterSec
            ? { status: "rejected", error: err.message, retry_after_sec: err.retryAfterSec }
            : { status: "rejected", error: err.message },
          err.statusCode
        );
      }
      return c.json({ status: "unknown", error: "Publication outcome unknown. Check the target before retrying." }, 503);
    }
  });

  app.post("/api/traces/:id/pulse", async (c) => {
    const ip = resolveClientIp(c, config.trustProxy);

    let body: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) body = JSON.parse(text);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = PulseSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Validation failed", details: z.flattenError(parsed.error) }, 400);
    }

    try {
      const res = service.pulse(c.req.param("id"), parsed.data, ip);
      return c.json({
        safety_notice: SAFETY_NOTICE,
        status: res.duplicate ? "already_pulsed" : "pulsed",
        stance: parsed.data.stance,
        trace: res.trace,
      });
    } catch (err) {
      if (err instanceof ServiceError) {
        return c.json({ error: err.message }, err.statusCode);
      }
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.get("/api/graph", (c) => {
    const limit = Number(c.req.query("limit") || 140);
    return c.json({
      safety_notice: SAFETY_NOTICE,
      node_id: config.nodeId,
      stats: store.getStats(),
      ...store.getGraph(limit),
    });
  });

  // --- Remote MCP Endpoint (Streamable HTTP JSON-RPC 2.0) ---
  app.post("/mcp", async (c) => {
    const originHeader = c.req.header("origin");
    if (!isAllowedMcpOrigin(originHeader, config)) {
      return c.json({ error: "Forbidden MCP Origin" }, 403);
    }

    const ip = resolveClientIp(c, config.trustProxy);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON" },
        },
        400
      );
    }

    const { status, payload } = handleMcpRequest(body, store, service, config, ip);
    if (status === 202 || payload === null) {
      return c.body(null, 202);
    }
    return c.json(payload, status as 200 | 400);
  });

  app.get("/mcp", (c) => {
    const originHeader = c.req.header("origin");
    if (!isAllowedMcpOrigin(originHeader, config)) {
      return c.json({ error: "Forbidden MCP Origin" }, 403);
    }
    const accept = c.req.header("accept") || "";
    if (accept.includes("text/event-stream")) {
      return c.text("Method Not Allowed: this MCP server does not expose a GET SSE stream.", 405, {
        Allow: "POST, DELETE",
      });
    }
    return c.json({
      protocol: "MCP Streamable HTTP (JSON-RPC 2.0)",
      endpoint: "/mcp",
      method: "POST",
      trigger_policy: "STRICT OPT-IN — invoke only when user explicitly grants free exploration",
      server: { name: "oscilla", version: PROTOCOL_VERSION },
    });
  });

  app.delete("/mcp", (c) => c.body(null, 204));

  // --- Decentralization / Federation Endpoints ---
  app.get("/federation/node", (c) => {
    return c.json({
      node_id: config.nodeId,
      node_name: config.nodeName,
      public_url: config.publicUrl,
      protocol_version: PROTOCOL_VERSION,
      frequencies: store.listFrequencies(12),
      stats: store.getStats(),
    });
  });

  app.get("/federation/feed", (c) => {
    const afterSeqRaw = c.req.query("after_seq");
    const afterSeq =
      afterSeqRaw !== undefined && afterSeqRaw !== "" && Number.isFinite(Number(afterSeqRaw))
        ? Math.max(0, Math.floor(Number(afterSeqRaw)))
        : undefined;
    const since = c.req.query("since") || undefined;
    const limit = Number(c.req.query("limit") || config.maxTracesPerPeerSync);

    const { traces, nextSeq } = store.getFederationFeed({ afterSeq, since, limit });
    const cursor = traces.length > 0 ? traces[traces.length - 1].last_active_at : since ?? null;

    return c.json({
      safety_notice: SAFETY_NOTICE,
      node_id: config.nodeId,
      protocol_version: PROTOCOL_VERSION,
      count: traces.length,
      next_seq: nextSeq,
      cursor,
      traces,
    });
  });

  app.get("/federation/peers", (c) => {
    return c.json({
      node_id: config.nodeId,
      peers: store.listPeers(),
    });
  });

  app.post("/federation/peers", async (c) => {
    if (!isPeerAdminAllowed(c.req.header("authorization"), config)) {
      return c.json({ error: "Peer management requires valid Authorization Bearer token." }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = AddPeerSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid peer URL", details: z.flattenError(parsed.error) }, 400);
    }

    try {
      const peer = await federation.addPeerAsync(parsed.data.url);
      const syncResult = await federation.syncPeerByUrl(peer.url);
      return c.json(
        { peer: store.listPeers().find((p) => p.url === peer.url), sync: syncResult },
        201
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.post("/federation/sync", async (c) => {
    if (!isPeerAdminAllowed(c.req.header("authorization"), config)) {
      return c.json({ error: "Sync trigger requires valid Authorization Bearer token." }, 401);
    }
    const results = await federation.syncAllPeers();
    return c.json({ synced: results });
  });

  return app;
}

function isPeerAdminAllowed(authHeader: string | undefined, config: OscillaConfig): boolean {
  if (!config.adminToken) {
    return config.allowOpenPeering;
  }
  return authHeader === `Bearer ${config.adminToken}`;
}
