import type { Pool, PoolClient } from "pg";
import { join } from "node:path";
import { z } from "zod";
import { check } from "./facts.ts";
import {
  digest,
  id,
  readSupplement,
  publishSupplement,
  unique,
} from "./supplement.ts";
import { calendar } from "./calendar.ts";
import { publishArchiveCalendar } from "./calendar-publish.ts";
import { stageAudit } from "./audit-stage.ts";
import { publishArchiveAudit } from "./audit-publish.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";

const body = z.strictObject({
  games: z
    .array(
      z.strictObject({
        unit_id: id,
        revision: z.int().positive(),
        document_hash: digest,
        projection_hash: digest,
      }),
    )
    .min(1),
  layers: z.array(
    z.strictObject({
      revision: z.int().positive(),
      dataset_id: id,
      calendar: digest,
      audit: digest,
    }),
  ),
});
async function stage(
  pool: Pool | PoolClient,
  dir: string,
  verifyOnly: boolean,
) {
  const { m, data, manifestHash } = readSupplement(dir, "archive");
  const input = body.parse(data);
  unique(input.games, (g) => g.unit_id);
  unique(input.layers, (a) => a.revision);
  unique(input.layers, (a) => a.dataset_id);
  const layers = [];
  for (const x of input.layers) {
    check(x.dataset_id !== m.dataset_id, "Archive must be separate");
    const path = join(dir, String(x.revision));
    const dates = calendar(join(path, "calendar"));
    check(
      dates.m.dataset_id === x.dataset_id &&
        dates.m.release_id === x.calendar &&
        dates.input.games.every((g) => g.revision === x.revision),
      "Archive calendar mismatch",
    );
    const audit = await stageAudit(pool, join(path, "audit"));
    check(
      audit.m.dataset_id === x.dataset_id && audit.m.release_id === x.audit,
      "Archive audit mismatch",
    );
    layers.push({ x, dates, audit });
  }
  return { m, input, manifestHash, layers, verifyOnly };
}
type Archive = Awaited<ReturnType<typeof stage>>;

async function prepare(
  c: PoolClient,
  { m, input, layers, verifyOnly }: Archive,
  prior: string,
  s: string,
  retained?: string,
) {
  const d = m.dataset_id;
  const anchor = {
    dataset_id: d,
    snapshot_id: prior,
    ...(retained ? { retained } : {}),
  };
  await c.query(
    `CREATE TEMP TABLE editions ON COMMIT DROP AS SELECT h.* FROM game_history h
 JOIN original_store.binding b USING(dataset_id,snapshot_id)
 WHERE h.dataset_id=$1 AND h.snapshot_id=$2`,
    [d, prior],
  );
  await c.query(
    "CREATE UNIQUE INDEX ON editions(unit_id,source_revision); ANALYZE editions",
  );
  const matches = await c.query(
    `SELECT count(*)::int n, (SELECT count(*)::int FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2) required
 FROM editions e JOIN json_to_recordset($3) x(unit_id text,revision int,document_hash text,projection_hash text)
 ON (e.unit_id,e.source_revision,e.document_hash,e.projection_hash)=(x.unit_id,x.revision,x.document_hash,x.projection_hash)
 WHERE e.is_current AND e.facts_dataset_id=$1 AND e.facts_snapshot_id=$2`,
    [d, prior, JSON.stringify(input.games)],
  );
  check(
    matches.rows[0].n === input.games.length &&
      matches.rows[0].required === input.games.length,
    "Expected matching original snapshot",
  );
  const inventory = await c.query<{
    source_revision: number;
    facts_dataset_id: string;
    facts_snapshot_id: string;
    n: number;
  }>(
    `SELECT source_revision,facts_dataset_id,facts_snapshot_id,count(*)::int n FROM editions WHERE NOT is_current GROUP BY 1,2,3`,
  );
  check(inventory.rowCount === layers.length, "Incomplete archive inventory");
  const targets = [];
  for (const { x, dates, audit } of layers) {
    const base = inventory.rows.find(
      (r) =>
        r.source_revision === x.revision && r.facts_dataset_id === x.dataset_id,
    );
    check(
      base && base.n === dates.input.games.length,
      "Archive membership mismatch",
    );
    const cal = await publishArchiveCalendar(
      c,
      dates,
      base.facts_snapshot_id,
      verifyOnly,
      anchor,
    );
    const evidence = await publishArchiveAudit(
      c,
      audit,
      cal.snapshot_id,
      verifyOnly,
      anchor,
    );
    targets.push({
      dataset_id: x.dataset_id,
      snapshot_id: evidence.snapshot_id,
      revision: x.revision,
    });
  }
  await c.query(`CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT dataset_id,unit_id,facts_revision local_rev FROM editions WHERE is_current`);
  await c.query(
    `CREATE TEMP TABLE revised ON COMMIT DROP AS
 SELECT e.dataset_id,e.unit_id,e.source_revision,e.is_current,e.release_id,e.facts_dataset_id,
 CASE WHEN e.is_current THEN $1 ELSE a.snapshot_id END facts_snapshot_id,
 CASE WHEN e.is_current THEN e.facts_revision ELSE a.revision END facts_revision
 FROM editions e LEFT JOIN json_to_recordset($2) x(dataset_id text,snapshot_id text,revision int)
 ON x.dataset_id=e.facts_dataset_id AND x.revision=e.source_revision AND NOT e.is_current
 LEFT JOIN snapshot_member a ON (a.dataset_id,a.snapshot_id,a.unit_id)=(x.dataset_id,x.snapshot_id,e.unit_id)`,
    [s, JSON.stringify(targets)],
  );
  await c.query("ANALYZE proposed;ANALYZE revised");
}
async function publish(
  c: PoolClient,
  { m, input, manifestHash }: Archive,
  prior: string,
  s: string,
) {
  const d = m.dataset_id;
  await c.query(
    "INSERT INTO source_release VALUES ($1,$2,$3,$4,$5,$6,'local-only',$7)",
    [
      d,
      m.release_id,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      manifestHash,
      m.profile,
    ],
  );
  await c.query(
    "INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count) VALUES ($1,$2,'archive','archive',$3,$4)",
    [d, m.release_id, m.content_hash, input.games.length + input.layers.length],
  );
  await snapshotHeader(c, m, "archive", prior, s);
  await inherit(c, d, prior, s, "archive", false);
  for (const table of ["history_store.binding", "original_store.binding"]) {
    await c.query(
      `INSERT INTO ${table} SELECT dataset_id,$1,release_id FROM ${table} WHERE dataset_id=$2 AND snapshot_id=$3`,
      [s, d, prior],
    );
  }
  await c.query("INSERT INTO archive_store.binding VALUES($1,$2,$3)", [
    d,
    s,
    m.release_id,
  ]);
  await c.query(
    "INSERT INTO history_store.link SELECT dataset_id,$1,unit_id,source_revision,facts_dataset_id,facts_snapshot_id,facts_revision FROM revised",
    [s],
  );
  await c.query(
    `INSERT INTO coverage SELECT dataset_id,$1,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code
 FROM coverage WHERE dataset_id=$2 AND snapshot_id=$3`,
    [s, d, prior],
  );
  await c.query(
    "ANALYZE history_store.link;ANALYZE history_store.binding;ANALYZE original_store.binding;ANALYZE archive_store.binding;ANALYZE analysis_v1.snapshot_member",
  );
  return 0;
}
async function verify(c: PoolClient, { m }: Archive, s: string, prior: string) {
  const d = m.dataset_id;
  await inherit(c, d, prior, s, "archive", true);
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  const meta = await c.query(
    `SELECT 1 FROM snapshot a JOIN snapshot b ON a.dataset_id=b.dataset_id AND a.previous_snapshot_id=b.snapshot_id
 JOIN original_store.binding o ON o.dataset_id=a.dataset_id AND o.snapshot_id=a.snapshot_id
 JOIN original_store.binding old ON old.dataset_id=b.dataset_id AND old.snapshot_id=b.snapshot_id AND old.release_id=o.release_id
 JOIN source_file f ON f.dataset_id=a.dataset_id AND f.release_id=$4 AND f.content_hash=$5 AND f.file_id='archive'
 WHERE a.dataset_id=$1 AND a.snapshot_id=$2 AND b.snapshot_id=$3 AND (a.rules_hash,a.identities_hash,a.members_hash)=(b.rules_hash,b.identities_hash,b.members_hash)`,
    [d, s, prior, m.release_id, m.content_hash],
  );
  check(meta.rowCount === 1, "Archive metadata mismatch");
  const diff = await c.query(
    `WITH stored AS (SELECT g.unit_id,g.source_revision,g.is_current,g.facts_dataset_id,g.facts_snapshot_id,g.facts_revision,h.release_id FROM edition_context g
 JOIN game_history h USING(dataset_id,snapshot_id,unit_id,source_revision)
 WHERE g.dataset_id=$1 AND g.snapshot_id=$2 AND g.release_id=$3 AND g.blocking_count=0)
 SELECT 1 FROM stored g FULL JOIN revised e USING(unit_id,source_revision)
 WHERE (g.release_id,g.is_current,g.facts_dataset_id,g.facts_snapshot_id,g.facts_revision)
 IS DISTINCT FROM (e.release_id,e.is_current,e.facts_dataset_id,e.facts_snapshot_id,e.facts_revision) LIMIT 1`,
    [d, s, m.release_id],
  );
  check(!diff.rowCount, "Archive facts or validation mismatch");
  const detached = await c.query(`SELECT 1 FROM revised h
 JOIN source_issue i ON (i.dataset_id,i.unit_id,i.revision)=(h.facts_dataset_id,h.unit_id,h.facts_revision)
 LEFT JOIN history_store.relay_source r ON (r.dataset_id,r.batch,r.unit_id,r.source_revision,r.event_seq)=(h.dataset_id,h.release_id,h.unit_id,h.source_revision,i.event_sequence)
 WHERE NOT h.is_current AND i.event_id IS NOT NULL AND
 (i.event_id,i.source_event_id,i.source_endpoint,i.source_block_index,i.source_event_index)
 IS DISTINCT FROM (r.event_id,r.source_event_id,r.source_endpoint,r.source_block_index,r.source_event_index) LIMIT 1`);
  check(!detached.rowCount, "Archive warning source location mismatch");
}

export async function importArchive(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
  retained?: string,
) {
  const data = await stage(pool, dir, verifyOnly);
  const result = await publishSupplement(
    pool,
    data,
    prior,
    verifyOnly,
    "archive",
    {
      prepare: (client, rows, base, s) =>
        prepare(client, rows, base, s, retained),
      publish,
      verify,
    },
  );
  return {
    ...result,
    archived: data.layers.reduce((n, l) => n + l.dates.input.games.length, 0),
  };
}
