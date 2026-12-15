import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { requireThat, parse } from "../../src/habitat/common.js";
import { preparePrivateFiles } from "../../src/habitat/storage.js";
import { Space, address } from "../spaces/space.js";
import { publicPart } from "../../web/lib/grants.mjs";

const profile = z.strictObject({
  version: z.literal("oscilla-online-1"), origin: z.string(), secret: z.string().max(160),
  spaces: z.array(address).length(2),
});
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });

function location(directory: string, origin: string, create: boolean) {
  const url = new URL(origin);
  requireThat(origin === "https://" + url.hostname && url.hostname.includes(".") && !isIP(url.hostname) &&
    !url.hostname.endsWith(".localhost") && !url.hostname.endsWith(".local") && url.hostname.length < 200, "INVALID");
  const home = resolve(directory);
  requireThat(directory.trim() && !home.startsWith("\\\\") && dirname(home) !== home, "INVALID");
  for (let p = dirname(home); p !== dirname(p); p = dirname(p)) requireThat(stat(p)?.isDirectory(), "UNAVAILABLE");
  requireThat(create ? !stat(home) : stat(home)?.isDirectory(), "UNAVAILABLE");
  const file = join(home, "issuer.oscilla-space.json");
  if (!create) {
    const entry = stat(file);
    requireThat(entry?.isFile() && entry.nlink === 1 && entry.size > 0 && entry.size <= 2048, "UNAVAILABLE");
  }
  preparePrivateFiles(home, [file], create);
  requireThat(stat(file)?.isFile() && stat(file)?.nlink === 1, "UNAVAILABLE");
  return { home, file };
}

export function createPilot(directory: string, origin: string) {
  const { home, file } = location(directory, origin, true);
  const { privateKey } = generateKeyPairSync("ed25519");
  const secret = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
  const spaces = [
    Space.create(join(home, "a"), { name: "海边来信", topic: "潮汐", quotaKiB: 256 }).space,
    Space.create(join(home, "b"), { name: "山间手记", topic: "岩层", quotaKiB: 256 }).space,
  ];
  writeFileSync(file, JSON.stringify({ version: "oscilla-online-1", secret, origin, spaces }));
  return { origin, issuer: publicPart(privateKey) };
}

export function loadPilot(directory: string, origin: string) {
  const { home, file } = location(directory, origin, false);
  const local = parse(profile, JSON.parse(readFileSync(file, "utf8")));
  requireThat(local.origin === origin && local.spaces[0] !== local.spaces[1], "DENIED");
  const privateKey = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.from(local.secret, "base64url") });
  requireThat(privateKey.asymmetricKeyType === "ed25519", "DENIED");
  const entries = local.spaces.map((space, i) => ({ space, path: join(home, i ? "b" : "a") }));
  return { issuer: publicPart(privateKey), privateKey, origin, entries };
}
export type Pilot = ReturnType<typeof loadPilot>;
