import { lstatSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { requireThat } from "../../src/habitat/common.js";
import { preparePrivateFiles } from "../../src/habitat/storage.js";
import { nonce } from "../../web/lib/grants.mjs";
import type { Invite } from "./desk.js";

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

// The host credential lives only in memory. Only guest filenames go to the console.
type FileInvite = Invite & { slot?: string };
export function writeInvites(invites: FileInvite[]) {
  const dir = resolve(tmpdir(), "oscilla-invites-" + nonce());
  requireThat(!dir.startsWith("\\\\") && !stat(dir), "UNAVAILABLE");
  const paths: Record<string, string> = Object.create(null);
  function remove(slot: string) {
    const file = paths[slot];
    if (file && stat(dir)?.isDirectory() && stat(file)?.isFile()) unlinkSync(file);
    delete paths[slot];
  }
  function add({ slot, ...invite }: FileInvite) {
    const key = slot ?? invite.role;
    requireThat((invite.role === "read" || invite.role === "write") &&
      (key === invite.role || (key.startsWith(invite.role + "-") && /^(read|write)-[1-9]\d?$/.test(key))) &&
      !Object.hasOwn(paths, key), "INVALID");
    const file = join(dir, key + ".oscilla-space.json");
    const parent = stat(dir);
    requireThat((!parent || parent.isDirectory()) && !stat(file), "UNAVAILABLE");
    paths[key] = file;
    try {
      preparePrivateFiles(dir, [file], true);
      const entry = stat(file);
      requireThat(stat(dir)?.isDirectory() && entry?.isFile() && entry.nlink === 1, "UNAVAILABLE");
      writeFileSync(file, JSON.stringify(invite));
      return file;
    } catch (error) { remove(key); throw error; }
  }
  function clear() {
    for (const slot of Object.keys(paths)) remove(slot);
    if (stat(dir)?.isDirectory()) rmdirSync(dir);
  }
  try {
    for (const invite of invites) add(invite);
    return { paths, add, remove, clear };
  } catch (error) { clear(); throw error; }
}
