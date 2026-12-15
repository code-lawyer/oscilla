import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HabitatError, requireThat } from "../../src/habitat/common.js";
import { connectVisitor, hostSpace, startHub } from "./hub.js";
import { Space } from "./space.js";
import { loopback } from "./transport.js";

// Disposable fixtures only. No caller-selected folder, user database, model,
// real registration or timer-driven retries are needed for this rehearsal.
export async function demo() {
  const base = mkdtempSync(join(tmpdir(), "oscilla-spaces-demo-"));
  const a = join(base, "a"), b = join(base, "b");
  const hosts: Awaited<ReturnType<typeof hostSpace>>[] = [];
  const spaces: Space[] = [];
  function open(path: string, write = false) {
    const space = Space.open(path, write);
    spaces.push(space);
    return space;
  }
  try {
    const A = Space.create(a, { name: "海边", topic: "自然" }).space;
    const B = Space.create(b, { name: "山中", topic: "时间" }).space;
    const hub = await startHub();
    try {
      const left = open(a, true);
      hosts.push(await hostSpace(left, hub.tickets.host));
      hosts.push(await hostSpace(open(b, true), hub.tickets.host));
      const visitor = await connectVisitor(hub.tickets.write);
      const count = (await visitor.call("discover")).items.length;
      const first = await visitor.call("enter", { space: A });
      const body = "退潮时，礁石上留着贝壳。";
      const note = await visitor.call("remember", { space: A, body, operation_id: "tide" });
      const pointer = { space: A, entry_id: note.entry_id, revision: note.revision };
      await visitor.call("leave", { space: A });
      await visitor.call("enter", { space: A });
      const prior = await visitor.call("read", pointer);
      await visitor.call("leave", { space: A });
      const other = await visitor.call("enter", { space: B });
      const question = "山上的贝壳让人想到很久以前的海。";
      const local = await visitor.call("remember", { space: B, body: question, operation_id: "mountain" });
      await hosts[0].close();
      left.close();
      const second = await visitor.call("read", { space: B, entry_id: local.entry_id, revision: local.revision });
      const onlineDuringStop = (await visitor.call("discover")).items.length;
      await visitor.call("leave", { space: B });
      visitor.close();
      const later = await connectVisitor(hub.tickets.read);
      let offline;
      try { await later.call("enter", { space: A }); }
      catch (error) {
        if (!(error instanceof HabitatError)) throw error;
        offline = error.code;
      }
      const restored = open(a);
      const summary = await restored.summarize();
      hosts.push(await hostSpace(restored, hub.tickets.host));
      const back = await later.call("enter", { space: A });
      const current = await later.call("read", pointer);
      const excerpts = (await later.call("summaries", { space: A })).items;
      await later.call("leave", { space: A });
      later.close();
      const separateWorks = prior.body === body && second.body === question && back.items.length === 1;
      const originalRecovered = current.body === body && current.body_visit === first.visit_id;
      requireThat(count === 2 && !other.items.length && separateWorks && offline === "OFFLINE" &&
        onlineDuringStop === 1 && first.visit_id !== back.visit_id && originalRecovered &&
        excerpts[0]?.revision === note.revision && back.access === "read", "UNAVAILABLE");
      return { state: "finished", host: loopback, simulation: "script", physicalHosts: 1, spaces: count,
        firstVisit: note.status, secondSpaceInitiallyEmpty: !other.items.length, separateWorks,
        offline, onlineDuringStop, newVisit: first.visit_id !== back.visit_id, originalRecovered,
        readOnly: back.access === "read", localExcerpts: excerpts.length, modelCalls: summary.requests, cleaned: true };
    } finally {
      await hub.close();
      await Promise.all(hosts.map(h => h.close()));
    }
  } finally {
    for (const space of spaces) space.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}
