import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { HabitatError, type Failure, parse, requireThat } from "../habitat/common.js";
import type { Habitat } from "../habitat/service.js";
import { Connections } from "./connection.js";

const assets: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"],
  "/console.css": ["console.css", "text/css"],
  "/identity.js": ["identity.js", "text/javascript"],
  "/console.js": ["console.js", "text/javascript"],
  "/beacon.svg": ["beacon.svg", "image/svg+xml"],
};
const statuses: Record<Failure, number> = {
  DENIED: 403, INVALID: 400, UNAVAILABLE: 404, CONFLICT: 409, QUOTA: 507,
  OFFLINE: 503, CHECK_RESULT: 409, DISPUTED: 409, BUSY: 429, LIMIT: 413, STOPPED: 409,
};
const maxBytes = 96 * 1024;
async function input(req: IncomingMessage) {
  requireThat(Number(req.headers["content-length"] ?? 0) <= maxBytes, "LIMIT");
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    requireThat(total <= maxBytes, "LIMIT");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } catch { throw new HabitatError("INVALID"); }
}

function secretEquals(value: string, expected: string) {
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function control(h: Habitat, links: Connections, pass: string, action: string, token: string, body: unknown,
                 signal?: AbortSignal) {
  if (action === "challenge" || action === "enter") {
    requireThat(secretEquals(token, pass), "DENIED");
    if (action === "challenge") return { nonce: h.challenge(body) };
    const data = parse(z.strictObject({ nonce: z.string().max(200), signature: z.string().max(128) }), body);
    return h.enter(data.nonce, data.signature);
  }
  requireThat(token.startsWith("visit_") && h.open(token).role === "control", "DENIED");
  switch (action) {
    case "open": return h.open(token);
    case "status": return { ...h.status(token), visitors: links.visitors(token).length };
    case "read_set": return h.readSet(token, body);
    case "observe": return h.observe(token, body);
    case "summary_queue": return h.summaryQueue(token, body);
    case "summary_preview": return h.previewSummaries(token, body);
    case "summary_run": return h.runSummaries(token, body, signal);
    case "summary_stop": return h.stopSummaries(token, body);
    case "summary_withdraw": return h.withdrawSummary(token, body);
    case "summaries": return h.listSummaries(token, body);
    case "save": case "read": case "move": case "mkdir": case "list": case "find": case "history":
    case "markdown": case "guide": case "backlinks": case "remember":
    case "reference": case "fork": case "propose": case "approve": case "dismiss": case "reconcile":
    case "assess": case "disputed": case "erase": return h[action](token, body);
    case "review": return h.review(token);
    case "export": return h.exportSpace(token, body);
    case "verify_source": return h.verifySource(token, body);
    case "pair": return links.pair(token, body);
    case "visitors": return links.visitors(token);
    case "pause": return links.pause(token);
    case "disconnect": return links.pause(token, parse(z.strictObject({ code: z.string().min(1) }), body).code);
    case "retire": {
      const result = h.retire(token, body);
      links.pause(token);
      return result;
    }
    case "leave":
      links.pause(token);
      h.revoke(token);
      return { status: "left" };
    default: throw new HabitatError("UNAVAILABLE");
  }
}

export function createBridge(h: Habitat, pass: string) {
  const links = new Connections(h);
  let nextWindow = 0, count = 0;
  return createServer({ requestTimeout: 10000, headersTimeout: 8000, maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    try {
      const host = "127.0.0.1:" + req.socket.localPort;
      requireThat(req.headers.host === host && req.socket.remoteAddress === "127.0.0.1", "DENIED");
      const path = req.url ?? "";
      if (req.method === "GET" && Object.hasOwn(assets, path)) {
        const [file, type] = assets[path];
        const bytes = readFileSync(new URL("../../habitat-ui/" + file, import.meta.url));
        res.setHeader("Content-Type", type + "; charset=utf-8");
        res.end(bytes);
        return;
      }
      const route = /^\/(agent|control)\/([a-z_]+)$/.exec(path);
      requireThat(req.method === "POST" && route, "UNAVAILABLE");
      const browser = route[1] === "control";
      requireThat(browser ? req.headers.origin === "http://" + host :
        !req.headers.origin && !req.headers["sec-fetch-site"], "DENIED");
      requireThat(req.headers["x-oscilla-local"] === "1" &&
        req.headers["content-type"] === "application/json" && !req.headers["content-encoding"], "DENIED");
      const token = /^Bearer ([\w-]{1,100})$/.exec(req.headers.authorization ?? "")?.[1];
      requireThat(token && (browser || /^device_[\w-]{24}$/.test(token)), "DENIED");
      if (nextWindow <= Date.now()) { nextWindow = Date.now() + 60000; count = 0; }
      // Stopping a visit must remain possible even when a connector is busy.
      if (!browser || !["pause", "leave", "disconnect", "retire", "summary_stop"].includes(route[2])) {
        requireThat(++count <= 900, "BUSY");
      }
      const data = await input(req);
      const disconnect = browser && route[2] === "summary_run" ? new AbortController() : null;
      if (disconnect) {
        res.once("close", () => { if (!res.writableFinished) disconnect.abort(); });
        if (res.destroyed) disconnect.abort();
      }
      const result = browser ? await control(h, links, pass, route[2], token, data, disconnect?.signal)
        : links.agent(token, route[2], data);
      res.end(JSON.stringify(result));
    } catch (error) {
      const code = error instanceof HabitatError ? error.code : "UNAVAILABLE";
      if (!req.complete) { res.setHeader("Connection", "close"); req.resume(); }
      res.statusCode = error instanceof HabitatError ? statuses[code] : 500;
      res.end(JSON.stringify({ error: code }));
    }
  });
}
