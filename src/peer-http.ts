import { type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

export type PeerResolver = (host: string) => Promise<LookupAddress[]>;

// Conservative public peering policy. Reject special-use blocks as a whole,
// including transition mechanisms and IPv4-mapped IPv6 literals.
const excluded = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) excluded.addSubnet(address, prefix);
const unicastV6 = new BlockList();
unicastV6.addSubnet("2000::", 3, "ipv6");
excluded.addSubnet("2001::", 23, "ipv6");
excluded.addSubnet("2001:db8::", 32, "ipv6");
excluded.addSubnet("2002::", 16, "ipv6");
excluded.addSubnet("3fff::", 20, "ipv6");

export function isPrivateOrReservedIp(ip: string): boolean {
  if (ip.includes("%")) return true;
  switch (isIP(ip)) {
    case 4: return excluded.check(ip);
    case 6: return !unicastV6.check(ip, "ipv6") || excluded.check(ip, "ipv6");
    default: return true;
  }
}

async function resolve(host: string, resolver: PeerResolver) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      resolver(host),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, 8000); }),
    ]);
  } catch {
    throw new Error("Unable to resolve peer hostname: " + host);
  } finally {
    clearTimeout(timer);
  }
}

// Scope DNS answers to a single sync. Keep the URL intact for Host, TLS SNI
// and certificate validation. Neither request may perform another lookup.
export async function peerLookup(host: string, blocked: (ip: string) => boolean,
  resolver: PeerResolver = name => lookup(name, { all: true })): Promise<LookupFunction> {
  const family = isIP(host);
  const results = family ? [{ address: host, family }] : await resolve(host, resolver);
  const records = results.map(({ address, family }) => ({ address, family }));
  if (!records.length || records.some(r => !r.family || isIP(r.address) !== r.family || blocked(r.address))) {
    throw new Error("Invalid or private/reserved peer address (SSRF protection): " + host);
  }
  return (name, options, callback) => {
    const matches = options.family ? records.filter(r => r.family === options.family) : records;
    process.nextTick(() => {
      if (name !== host || !matches.length) callback(new Error("No validated peer address"), "");
      else if (options.all) callback(null, matches.map(r => ({ ...r })));
      else callback(null, matches[0].address, matches[0].family);
    });
  };
}

export async function peerJson(url: URL, lookup: LookupFunction, phase: "node" | "feed") {
  const handshake = phase === "node";
  const maxBytes = handshake ? 256 * 1024 : 2 * 1024 * 1024;
  const transport = url.protocol === "https:" ? https : http;
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    transport.get(url, {
      lookup, agent: false, signal: AbortSignal.timeout(handshake ? 8000 : 10000),
      headers: { Accept: "application/json", "Accept-Encoding": "identity" },
    }, resolve).once("error", reject);
  });
  try {
    // http.get does not follow redirects. Never reconnect to a Location supplied by a peer.
    if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error((handshake ? "Node handshake" : "Feed fetch") + " failed (" + res.statusCode + ")");
    }
    const checkSize = (size: number) => {
      if (size > maxBytes) throw new Error("Remote response exceeds " + maxBytes + " byte limit");
    };
    checkSize(Number(res.headers["content-length"]));
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res) {
      total += chunk.length;
      checkSize(total);
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as unknown;
  } finally {
    res.destroy();
  }
}
