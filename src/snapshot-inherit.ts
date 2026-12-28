import type { PoolClient } from "pg";
import { z } from "zod";
import { id, digest } from "./supplement.ts";
import { check } from "./facts.ts";

export const sourceGame = z.strictObject({
  unit_id: id,
  revision: z.int().positive(),
  source_document_hash: digest,
  source_projection_hash: digest,
  season: z.int().positive(),
  official_date: z.iso.date(),
  competition: id,
  classification_hash: digest.nullable(),
});

export async function matchSourceGames(
  c: PoolClient,
  d: string,
  prior: string,
  games: z.infer<typeof sourceGame>[],
) {
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT u.dataset_id,u.unit_id,u.revision local_rev,g.season,g.official_date,a.competition,a.venue_id,x.roster_size
 FROM json_to_recordset($1) x(unit_id text,revision integer,source_document_hash text,source_projection_hash text,
 season integer,official_date date,competition text,classification_hash text,roster_size integer)
 JOIN game_context a ON a.dataset_id=$2 AND a.snapshot_id=$3 AND a.unit_id=x.unit_id
 JOIN calendar_store.season y ON y.dataset_id=a.dataset_id AND y.snapshot_id=a.snapshot_id AND y.season=x.season
 JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(a.dataset_id,a.unit_id,a.revision)
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(a.dataset_id,a.unit_id,a.revision)
 WHERE u.source_revision=x.revision::text AND u.source_document_hash=x.source_document_hash AND u.source_projection_hash=x.source_projection_hash
 AND (g.season,g.official_date,a.competition,a.classification_hash) IS NOT DISTINCT FROM (x.season,x.official_date,x.competition,x.classification_hash)`,
    [JSON.stringify(games), d, prior],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id);ANALYZE proposed");
  const counts = (
    await c.query(
      "SELECT (SELECT count(*)::int FROM proposed) found,count(*)::int required FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      [d, prior],
    )
  ).rows[0];
  check(
    counts.found === games.length && counts.required === games.length,
    "Expected matching calendar and source revisions",
  );
}
export const identityTables = [
  "link",
  "season",
  "span",
  "profile",
  "club",
  "registry",
  "stint",
] as const;
const calendarTables = [
  "calendar_store.season",
  "calendar_store.rule_set",
  "calendar_store.venue",
  "calendar_store.schedule_game",
  "game_context",
  "pitch_store.scope",
] as const;

const allTables = [
  ...calendarTables,
  ...identityTables.map((name) => `identity_store.${name}` as const),
] as const;
const auditTables = [
  ...allTables.filter((t) => t !== "game_context"),
  "reference_store.reference_set",
  "reference_store.batting_weight",
  "reference_store.fip_weight",
  "reference_store.zone_rule",
  "reference_store.trajectory_rule",
  "reference_store.calibration_rule",
  "reference_store.calibration_venue",
] as const;
async function snapshotColumns(
  c: PoolClient,
  table: (typeof allTables)[number] | (typeof auditTables)[number],
) {
  const cols = (
    await c.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position",
      table.includes(".") ? table.split(".") : ["analysis_v1", table],
    )
  ).rows.map((r) => r.column_name);
  check(
    cols.length > 2 && cols.every((n) => /^[a-z_0-9]+$/.test(n)),
    "Snapshot columns",
  );

  return cols;
}

export async function inherit(
  c: PoolClient,
  d: string,
  prior: string,
  s: string,
  stage:
    | "identity"
    | "reference"
    | "audit"
    | "history"
    | "original"
    | "archive"
    | "raw",
  verify: boolean,
  subset = false,
) {
  const inherited =
    stage === "history" ||
    stage === "original" ||
    stage === "archive" ||
    stage === "raw"
      ? ([...auditTables, "game_context"] as const)
      : stage === "identity"
        ? calendarTables
        : stage === "audit"
          ? auditTables
          : allTables;
  if (!verify) {
    for (const table of inherited) {
      const cols = await snapshotColumns(c, table);
      await c.query(
        `INSERT INTO ${table} SELECT ${cols.map((n) => (n === "snapshot_id" ? "$2" : subset && table === "calendar_store.schedule_game" && n === "unit_id" ? "CASE WHEN unit_id IN (SELECT unit_id FROM proposed) THEN unit_id END" : n)).join(",")} FROM ${table} WHERE dataset_id=$1 AND snapshot_id=$3`,
        [d, s, prior],
      );
    }

    return;
  }
  for (const table of inherited) {
    const cols = (await snapshotColumns(c, table))
      .filter((n) => n !== "snapshot_id")
      .join(",");
    const changed = await c.query(
      `WITH old_rows AS (SELECT ${cols} FROM ${table} WHERE dataset_id=$1 AND snapshot_id=$2),
 new_rows AS (SELECT ${cols} FROM ${table} WHERE dataset_id=$1 AND snapshot_id=$3)
 SELECT 1 FROM ((TABLE old_rows EXCEPT ALL TABLE new_rows) UNION ALL (TABLE new_rows EXCEPT ALL TABLE old_rows)) delta LIMIT 1`,
      [d, prior, s],
    );
    check(!changed.rowCount, "Inherited data changed: " + table);
  }
}
