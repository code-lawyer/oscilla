import { lstatSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { requireThat } from "../../src/habitat/common.js";
import { preparePrivateFiles } from "../../src/habitat/storage.js";
import type { Access } from "../spaces/space.js";
import { nonce } from "../../web/lib/grants.mjs";
import type { Invite } from "./desk.js";

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

// The host credential lives only in memory. Only guest filenames go to the console.
export function writeInvites(invites: Invite[]) {
  const dir = resolve(tmpdir(), "oscilla-invites-" + nonce());
  requireThat(!dir.startsWith("\\\\") && !stat(dir), "UNAVAILABLE");
  const paths: Partial<Record<Access, string>> = {};
  for (const { role } of invites) paths[role] = join(dir, role + ".oscilla-space.json");
  function remove(role: Access) {
    const file = paths[role];
    if (file && stat(dir)?.isDirectory() && stat(file)?.isFile()) unlinkSync(file);
    delete paths[role];
  }
  function clear() {
    remove("read");
    remove("write");
    if (stat(dir)?.isDirectory()) rmdirSync(dir);
  }
  try {
    preparePrivateFiles(dir, Object.values(paths), true);
    for (const invite of invites) {
      const file = paths[invite.role]!;
      requireThat(stat(dir)?.isDirectory() && stat(file)?.isFile() && stat(file)?.nlink === 1, "UNAVAILABLE");
      writeFileSync(file, JSON.stringify(invite));
    }
    return { paths, remove, clear };
  } catch (error) { clear(); throw error; }
}
