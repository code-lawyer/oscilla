import { once } from "node:events";
import { lstatSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check } from "../wire.js";
import { Device } from "./device.js";
import { type Limits, maxContributors } from "./limits.js";
import { loopback } from "./pair.js";
import { Relay } from "./relay.js";

async function availablePort() {
  const probe = createServer();
  probe.listen(0, loopback);
  await once(probe, "listening");
  const address = probe.address();
  await new Promise<void>(resolve => probe.close(() => resolve()));
  check(address && typeof address !== "string", "UNAVAILABLE");
  return address.port;
}

// No remote parameters or pre-existing home can enter this local rehearsal.
export async function demo(limits: Limits, copies: number) {
  check(Number.isInteger(copies) && copies >= 1 && copies <= maxContributors, "USAGE");
  const port = await availablePort();
  const root = mkdtempSync(join(tmpdir(), "oscilla-rehearsal-"));
  const homes = Array.from({ length: copies }, (_, i) => join(root, "device-" + (i + 1)));
  const source = join(root, "relay");
  const devices: Device[] = [];
  let relay: Relay | undefined;
  try {
    for (const home of homes) {
      const device = Device.prepare(home);
      devices.push(device);
      const request = device.request();
      const input = { request: request.data, confirm: request.fingerprint, accept: true };
      if (!relay) relay = Relay.prepare(source, { ...input, port });
      const invite = devices.length === 1 ? relay.invitation() : relay.add(input);
      device.join({ invite: invite.data, confirm: invite.fingerprint, accept: true, limits });
    }
    check(relay, "INCOMPLETE");
    const server = await relay.listen();
    try {
      const first = await devices[0].sync();
      for (const device of devices.slice(1)) await device.sync();
      devices[0].leave();
      const { state, revocation, storedBytes } = await devices[0].notify();
      let survivorReadback = null;
      if (copies > 1) {
        const again = await devices[copies - 1].sync();
        survivorReadback = again.state === "verified" && !again.downloaded;
        check(survivorReadback, "INCOMPLETE");
      }
      for (const device of devices.slice(1)) {
        device.leave();
        await device.notify();
      }
      const retired = devices.filter(device => {
        const local = device.status();
        return !local.hasIdentity && !local.storedBytes && local.revocation === "confirmed";
      }).length;
      const { revoked, sourceAvailable, readbacks, downloads } = relay.status();
      check(retired === copies && copies === downloads && revoked && sourceAvailable, "INCOMPLETE");
      return { host: loopback, copies, retired, survivorReadback, transport: first.transport,
        verifiedBytes: first.storedBytes, readbacks, resources: first.resources, revoked,
        local: { state, revocation, storedBytes }, sourceAvailable, cleaned: true };
    } finally { await server.close(); }
  } finally {
    relay?.close();
    for (const device of devices) device.close();
    for (const dir of [...homes, source]) {
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      rmSync(join(dir, dir === source ? "relay.sqlite" : "device.sqlite"), { force: true });
      rmdirSync(dir);
    }
    rmdirSync(root);
  }
}
