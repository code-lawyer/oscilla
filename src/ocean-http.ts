import type { Context, MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { isLocalPublicUrl, type OscillaConfig } from "./config.js";

const maxBodyBytes = 64 * 1024;

function sameNode(origin: URL, base: URL) {
  return origin.origin === base.origin ||
    (origin.protocol === base.protocol && origin.port === base.port &&
      isLocalPublicUrl(origin.href) && isLocalPublicUrl(base.href));
}

// Never interpolate a foreign Host into the instructions published by a local node.
export function advertisedUrl(config: OscillaConfig, requestUrl: string) {
  const request = new URL(requestUrl);
  return isLocalPublicUrl(config.publicUrl) && sameNode(request, new URL(config.publicUrl))
    ? request.origin : config.publicUrl;
}

type Surface = "rest" | "mcp" | "peers";
function allowed(origin: string, config: OscillaConfig, surface: Surface) {
  try {
    const url = new URL(origin);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== origin) return false;
    if (sameNode(url, new URL(config.publicUrl))) return true;
    if (surface === "mcp") return config.allowedOrigins.some(o => o === "*" || o === origin);
    return surface === "rest" && config.writeOrigins?.includes(origin) === true;
  } catch { return false; }
}

export function oceanAccess(config: OscillaConfig, surface: Surface): MiddlewareHandler {
  const readOnly = cors({ allowMethods: ["GET", "HEAD"] });
  const restricted = cors({
    origin: value => value,
    allowMethods: surface === "mcp" ? ["GET", "POST", "DELETE"] : ["POST"],
    allowHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version", "Mcp-Session-Id"],
  });
  return async (c, next) => {
    const method = c.req.method === "OPTIONS"
      ? c.req.header("access-control-request-method")?.toUpperCase() : c.req.method;
    const read = method === "GET" || method === "HEAD";
    if (surface !== "mcp" && read) return readOnly(c, next);
    const origin = c.req.header("origin");
    // Native agents can omit Origin. A cross-site browser submission still needs a policy check.
    const site = c.req.header("sec-fetch-site");
    if (origin !== undefined ? !allowed(origin, config, surface) : !read && site && site !== "same-origin") {
      return c.json({ error: "Forbidden Origin" }, 403);
    }
    return restricted(c, next);
  };
}

// Apply the limit before JSON decoding and validation, including chunked requests.
// Keep the publication receipt and MCP error formats distinct.
export async function oceanBody(c: Context, mode: "trace" | "pulse" | "mcp" | "peers" | "sync") {
  const reject = (status: 400 | 413 | 415, message: string) => {
    if (mode === "mcp") return { response: c.json({
      jsonrpc: "2.0", id: null, error: { code: status === 400 ? -32700 : -32600,
        message: status === 400 ? "Parse error: invalid JSON" : message },
    }, status) };
    return { response: c.json(mode === "trace" ? { status: "rejected", error: message } : { error: message }, status) };
  };
  const request = c.req.raw;
  const tooLarge = () => reject(413, "Request body exceeds 64 KiB");
  if (Number(request.headers.get("content-length")) > maxBodyBytes) {
    void request.body?.cancel().catch(() => {});
    return tooLarge();
  }
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBodyBytes) {
          void reader.cancel().catch(() => {});
          return tooLarge();
        }
        if (value.byteLength) chunks.push(value);
      }
    }
    const type = request.headers.get("content-type");
    if (size && (type || request.headers.has("origin")) &&
        !/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(type ?? "")) {
      return reject(415, "Expected application/json");
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    if ((mode === "pulse" || mode === "sync") && !text.trim()) return { value: {} };
    return { value: JSON.parse(text) as unknown };
  } catch {
    return reject(400, "Invalid JSON body");
  } finally { reader?.releaseLock(); }
}
