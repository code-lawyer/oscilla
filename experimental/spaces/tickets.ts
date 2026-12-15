import { lstatSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { id, parse, requireThat } from "../../src/habitat/common.js";
import { preparePrivateFiles } from "../../src/habitat/storage.js";
import { ticket, type Ticket } from "./transport.js";

const roles = ["host", "read", "write"] as const;
const name = (role: Ticket["role"]) => role + ".oscilla-space.json";
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

export function readTicket(path: string) {
  const file = resolve(path), home = dirname(file);
  const role = roles.find(role => name(role) === basename(file));
  requireThat(role && dirname(home) === resolve(tmpdir()) && /^oscilla-hub_[\w-]{24}$/.test(basename(home)), "DENIED");
  const info = stat(file);
  requireThat(stat(home)?.isDirectory() && info?.isFile() && info.nlink === 1 && info.size <= 4096, "DENIED");
  preparePrivateFiles(home, [file], false);
  const auth = parse(ticket, JSON.parse(readFileSync(file, "utf8")));
  requireThat(auth.role === role && Date.now() < auth.expires, "DENIED");
  return auth;
}

// The caller receives local filenames. No credential goes into argv, stdout,
// the model's tools, a user's space directory or the hub's permanent storage.
export function writeTickets(values: Record<Ticket["role"], Ticket>) {
  const home = join(tmpdir(), "oscilla-" + id("hub"));
  requireThat(!stat(home), "UNAVAILABLE");
  const files = roles.map(role => join(home, name(role)));
  function clear() {
    if (!stat(home)?.isDirectory()) return;
    for (const file of files) if (stat(file)?.isFile()) unlinkSync(file);
    rmdirSync(home);
  }
  try {
    preparePrivateFiles(home, files, true);
    for (const [i, role] of roles.entries()) writeFileSync(files[i], JSON.stringify(values[role]));
  } catch (error) { clear(); throw error; }
  return { paths: { host_ticket: files[0], read: files[1], write: files[2] }, clear };
}
