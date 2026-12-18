import fs from "node:fs";
import path from "node:path";

export interface OscillaConfig {
  nodeId: string;
  nodeName: string;
  publicUrl: string;
  host: string;
  port: number;
  dbPath: string;
  energyHalfLifeHours: number;
  seedDemo: boolean;
  peers: string[];
  syncIntervalMs: number;
  allowOpenPeering: boolean;
  allowPrivatePeers: boolean;
  trustProxy: boolean;
  allowedOrigins: string[];
  writeOrigins?: string[];
  adminToken: string;
  rateLimitPerMinute: number;
  emitCooldownSec: number;
  maxTracesPerPeerSync: number;
}

function loadDotEnv(cwd: string): void {
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function isLocalPublicUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === "") return fallback;
  return raw.toLowerCase() !== "false" && raw !== "0";
}

function parseCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => normalizeUrl(item))
    .filter(Boolean);
}

export function loadConfig(overrides: Partial<OscillaConfig> = {}): OscillaConfig {
  loadDotEnv(process.cwd());

  const port = overrides.port ?? Number(process.env.PORT ?? 3333);
  const host = overrides.host ?? (process.env.HOST || "127.0.0.1");
  const publicUrl = normalizeUrl(
    overrides.publicUrl ?? (process.env.PUBLIC_URL || `http://localhost:${port}`)
  );
  const localMode = isLocalPublicUrl(publicUrl);

  return {
    nodeId: overrides.nodeId ?? (process.env.NODE_ID || "oscilla-genesis"),
    nodeName: overrides.nodeName ?? (process.env.NODE_NAME || "Oscilla Genesis Ocean"),
    publicUrl,
    host,
    port,
    dbPath: overrides.dbPath ?? (process.env.DB_PATH || "./data/oscilla.db"),
    energyHalfLifeHours:
      overrides.energyHalfLifeHours ?? Number(process.env.ENERGY_HALF_LIFE_HOURS ?? 72),
    // Default false so experimental oceans are never silently contaminated by synthetic demo traces
    seedDemo: overrides.seedDemo ?? parseBoolEnv(process.env.SEED_DEMO, false),
    peers: overrides.peers ?? parseCsvEnv(process.env.PEERS),
    syncIntervalMs:
      overrides.syncIntervalMs ?? Number(process.env.SYNC_INTERVAL_MS ?? 60_000),
    // Secure by default: peer management requires ADMIN_TOKEN unless explicitly opened
    allowOpenPeering:
      overrides.allowOpenPeering ?? parseBoolEnv(process.env.ALLOW_OPEN_PEERING, false),
    allowPrivatePeers:
      overrides.allowPrivatePeers ?? parseBoolEnv(process.env.ALLOW_PRIVATE_PEERS, localMode),
    trustProxy: overrides.trustProxy ?? parseBoolEnv(process.env.TRUST_PROXY, false),
    allowedOrigins: overrides.allowedOrigins ?? parseCsvEnv(process.env.ALLOWED_ORIGINS),
    writeOrigins: overrides.writeOrigins ?? parseCsvEnv(process.env.OCEAN_WRITE_ORIGINS),
    adminToken: overrides.adminToken ?? (process.env.ADMIN_TOKEN || ""),
    rateLimitPerMinute:
      overrides.rateLimitPerMinute ?? Number(process.env.RATE_LIMIT_PER_MINUTE ?? 30),
    emitCooldownSec:
      overrides.emitCooldownSec ?? Number(process.env.EMIT_COOLDOWN_SEC ?? 15),
    maxTracesPerPeerSync:
      overrides.maxTracesPerPeerSync ?? Number(process.env.MAX_TRACES_PER_PEER_SYNC ?? 100),
  };
}
