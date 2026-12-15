import { z } from "zod";
import { label, parse, ref, requireThat, type Session } from "./common.js";
import type { HabitatDatabase } from "./database.js";

export const versionRef = z.strictObject({ entry_id: ref.startsWith("entry_"), revision: ref.startsWith("v_") });
export const relayBudget = 24 * 1024;
export const readSet = z.strictObject({ versions: z.array(versionRef).min(1).max(3) });
export type MemoryRef = z.infer<typeof versionRef>;
export type Origin = { recorded_visit: string | null; body_visit: string | null };
export type Links = (MemoryRef | null)[];

// Validate inside the write transaction. A saved historical reference is
// legitimate only if the reader saw that revision with the same current head.
export function validateLinks(db: HabitatDatabase, grant: Session, refs: MemoryRef[], currentOnly = false) {
  requireThat(new Set(refs.map(item => item.revision)).size === refs.length, "INVALID");
  for (const { entry_id, revision } of refs) {
    const seen = grant.seen.get(revision);
    requireThat(seen?.entry_id === entry_id, "DENIED");
    const current = db.get<{ head: string }>(`SELECT o.head FROM objects o
      JOIN revisions r ON r.entry_id=o.id WHERE o.space=? AND o.id=? AND r.revision=?`,
    grant.space, entry_id, revision);
    requireThat(current && current.head === seen.head && (!currentOnly || current.head === revision), "CONFLICT");
  }
}

export function recordOrigin(db: HabitatDatabase, grant: Session, revision: string,
                             bodyVisit: string | null, links: Links) {
  db.run("INSERT INTO revision_visits VALUES(?,?,?)", revision, grant.visitId, bodyVisit);
  links.forEach((source, position) => {
    db.run("INSERT INTO memory_links VALUES(?,?,?)", revision, position, source?.revision ?? null);
  });
  // Visit fields fit the fixed per-receipt overhead. Charge inherited links on
  // every version too, including the position of any now-unavailable source.
  return links.length ? Buffer.byteLength(JSON.stringify(links)) : 0;
}

// Both ends are scoped. Never copy a title, text or a dangling ID into a
// derivative. Deleting a source leaves only the position of the missing link.
export function readLinks(db: HabitatDatabase, space: string, entry: string | null, revision?: string) {
  const rows = db.all<{ target: string; entry_id: string | null; revision: string | null }>(`
    SELECT l.revision AS target,s.id AS entry_id,CASE WHEN s.id IS NOT NULL THEN r.revision END AS revision
    FROM memory_links l JOIN revisions t ON t.revision=l.revision
    JOIN objects o ON o.id=t.entry_id
    LEFT JOIN revisions r ON r.revision=l.source_revision
    LEFT JOIN objects s ON s.id=r.entry_id AND s.space=o.space
    WHERE o.space=? AND (? IS NULL OR o.id=?) ` + (revision ? "AND l.revision=? " : "") +
    "ORDER BY l.revision,l.position", space, entry, entry, ...(revision ? [revision] : []));
  const result = new Map<string, Links>();
  for (const { target, entry_id, revision } of rows) {
    const links = result.get(target) ?? [];
    links.push(entry_id && revision ? { entry_id, revision } : null);
    result.set(target, links);
  }
  return result;
}

export const guide = z.strictObject({
  mode: z.enum(["mixed", "recent", "older", "random"]).default("mixed"),
  topic: label.max(32).optional(), include_topics: z.boolean().optional(),
});
type Title = { id: string; head: string; name: string; body_bytes: number };

export function memoryGuide(db: HabitatDatabase, grant: Session, input: unknown) {
  const { mode, topic, include_topics } = parse(guide, input);
  // This is a live projection of explicit tags, not a summary or a history of
  // interests. The normal model menu never asks for the list of private tags.
  const topics = include_topics ? db.all<{ topic: string }>(`SELECT DISTINCT j.value AS topic
    FROM objects o JOIN revisions r ON o.head=r.revision AND r.entry_id=o.id, json_each(r.tags) j
    WHERE o.space=? AND o.kind='entry' ORDER BY topic LIMIT 17`, grant.space) : null;
  const index = topics ? { topics: topics.slice(0, 16).map(row => row.topic), more_topics: topics.length > 16 } : {};
  // No access log. "Older" is defined by current revision order, not popularity.
  const pick = (order: "recent" | "older" | "random", limit: number, skip: Title[] = []) => {
    const sort = { recent: "r.seq DESC", older: "r.seq", random: "random()" }[order];
    const filter = skip.length ? " AND o.id NOT IN (" + skip.map(() => "?").join(",") + ")" : "";
    const tagged = topic ? " AND EXISTS (SELECT 1 FROM json_each(r.tags) WHERE value=?)" : "";
    return db.all<Title>(`SELECT o.id,o.head,o.name,length(CAST(r.body AS BLOB)) AS body_bytes FROM objects o
      JOIN revisions r ON r.revision=o.head AND r.entry_id=o.id
      WHERE o.space=? AND o.kind='entry'` + tagged + filter + " ORDER BY " + sort + " LIMIT ?",
    grant.space, ...(topic ? [topic] : []), ...skip.map(row => row.id), limit).map(row => ({ ...row, selection: order }));
  };
  if (mode !== "mixed") return { ...index, items: pick(mode, 8) };
  const latest = pick("recent", 5);
  const older = pick("older", 1, latest);
  const items = [...latest, ...older];
  return { ...index, items: [...items, ...pick("random", 2, items)] };
}
