import { request, type IncomingMessage } from "node:http";
import { requireThat } from "../habitat/common.js";

type LocalRequest = { signal: AbortSignal; body?: string; headers?: Record<string, string> };

// A loopback URL alone does not keep a global proxy out of the request.
// Use a direct, single-use HTTP connection with no redirect or retry path.
export function requestLocal(endpoint: string, { signal, body, headers }: LocalRequest) {
  const url = new URL(endpoint);
  requireThat(url.protocol === "http:" && url.hostname === "127.0.0.1" &&
    !url.username && !url.password && !url.search && !url.hash, "INVALID");
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(url, {
      agent: false, signal, method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? headers : { ...headers, "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body) },
    }, resolve);
    req.once("error", reject);
    req.end(body);
  });
}

export async function readLocalJson(reply: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    size += chunk.length;
    requireThat(size <= limit, "LIMIT");
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
