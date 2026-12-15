import { z } from "zod";
import { parse, type Session } from "./common.js";
import type { HabitatDatabase } from "./database.js";
import { pagination } from "./library.js";

const query = z.strictObject({
  mode: z.enum(["linked", "branches", "merges", "missing"]).default("linked"),
  cursor: z.string().max(100).optional(),
});

// Only the current version of each downstream work contributes edges. An
// upstream version can be historical. Do not return a dangling source ID.
const graph = `WITH works AS (
  SELECT id, name, head FROM objects WHERE space=? AND kind='entry'
), edges AS (
  SELECT l.revision AS target, CASE WHEN origin.id IS NOT NULL THEN r.revision END AS source
  FROM works w JOIN memory_links l ON l.revision=w.head
  LEFT JOIN revisions r ON r.revision=l.source_revision
  LEFT JOIN works origin ON origin.id=r.entry_id
), targets AS (
  SELECT target, COUNT(source) AS links, COUNT(*)-COUNT(source) AS missing FROM edges GROUP BY target
), branches AS (
  SELECT source, COUNT(*) AS children FROM edges WHERE source IS NOT NULL GROUP BY source HAVING COUNT(*)>=2
)`;
const selection = {
  linked: "SELECT target AS revision, links AS n FROM targets WHERE links>0",
  merges: "SELECT target AS revision, links AS n FROM targets WHERE links>=2",
  missing: "SELECT target AS revision, missing AS n FROM targets WHERE missing>0",
  branches: "SELECT source AS revision, children AS n FROM branches",
};

type Counts = { works: number; links: number; branches: number; merges: number; missing: number };
type Row = { seq: number; entry_id: string; revision: string; name: string; current: number; count: number };

// An on-demand projection for the operator. No reading history, identity
// inference, additional writes or implicit permission to cite a version.
export function observeMemory(db: HabitatDatabase, grant: Session, input: unknown) {
  const { mode, cursor } = parse(query, input);
  const { after, seal } = pagination(grant, "observe/" + mode, cursor);
  return db.snapshot(() => {
    const counts = db.get<Counts>(graph + `
      SELECT (SELECT count(*) FROM works) AS works, (SELECT count(source) FROM edges) AS links,
        (SELECT count(*) FROM branches) AS branches,
        (SELECT count(*) FROM targets WHERE links>=2) AS merges,
        (SELECT count(*) FROM targets WHERE missing>0) AS missing`, grant.space)!;
    const rows = db.all<Row>(graph + `
      SELECT r.seq, r.entry_id, r.revision, w.name, w.head=r.revision AS current, x.n AS count
      FROM (${selection[mode]}) x JOIN revisions r ON r.revision=x.revision
      JOIN works w ON w.id=r.entry_id WHERE r.seq<? ORDER BY r.seq DESC LIMIT 9`,
    grant.space, after ? Number(after) : Number.MAX_SAFE_INTEGER);
    return { counts: { ...counts }, items: rows.slice(0, 8).map(({ seq, current, ...row }) => ({ ...row, current: !!current })),
      next: rows.length > 8 ? seal(String(rows[7].seq)) : null };
  });
}
