import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { check } from "./facts.ts";
import { fingerprint, type Manifest } from "./analysis-profile.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const key = z.string().min(1);
const inventory = z.strictObject({
  ids: z.array(key).min(1),
  rows: z
    .array(z.tuple([key, z.int().positive(), hash, hash, key, hash.nullable()]))
    .min(1),
});
export function selection(dir: string) {
  const path = join(dir, "selection.json");
  if (!existsSync(path)) return;
  const data = inventory.parse(JSON.parse(readFileSync(path, "utf8")));
  const ids = new Set(data.rows.map((r) => r[0]));
  check(
    ids.size === data.rows.length &&
      new Set(data.ids).size === data.ids.length &&
      data.ids.every((id) => ids.has(id)),
    "Invalid delta inventory",
  );
  return data;
}

function schema(role: string) {
  return readFileSync(
    new URL("../database/analysis-" + role + ".sql", import.meta.url),
    "utf8",
  );
}
// Keep the public column list and grants of the installed full-load views.
// Route only game-local releases. League catalogs still use snapshot bindings.
export async function installIncrement(c: PoolClient) {
  if (
    (await c.query("SELECT to_regclass('increment_store.route') installed"))
      .rows[0].installed
  )
    return;
  await c.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('analysis_v1/increment-install',0))",
  );
  if (
    (await c.query("SELECT to_regclass('increment_store.route') installed"))
      .rows[0].installed
  )
    return;
  await c.query(schema("increment"));
  for (const view of incrementViews()) await c.query(view);
}
function* incrementViews() {
  for (const [role, names] of Object.entries({
    history: ["game_history", "replay_event"],
    original: [
      "original_scope",
      "official_batter_line",
      "official_pitcher_line",
      "relay_detail",
      "height_bundle",
      "height_observation",
    ],
    raw: [
      "raw_edition",
      "relay_observation",
      "relay_batter_start",
      "relay_plate_result",
      "relay_runner_advance",
      "official_hand_source",
      "batting_profile_bundle",
      "height_selection_source",
    ],
    archive: ["analysis_v1.edition_context"],
  })) {
    const src = schema(role);
    for (const name of names) {
      const start = src.indexOf("CREATE VIEW " + name + " AS");
      const sql = src.slice(start, src.indexOf(";", start));
      const links = role === "history" || role === "archive";
      const view = sql
        .replace("CREATE VIEW", "CREATE OR REPLACE VIEW")
        .replace(
          links
            ? "USING(dataset_id,snapshot_id)"
            : "(r.dataset_id,r.batch)=(b.dataset_id,b.release_id)",
          links
            ? "USING(dataset_id,snapshot_id,unit_id)"
            : "(r.dataset_id,r.batch,r.unit_id)=(b.dataset_id,b.release_id,b.unit_id)",
        )
        .replace(
          role + "_store.binding b",
          "(SELECT m.dataset_id,m.snapshot_id,m.unit_id,coalesce(i." +
            role +
            "_batch,x.release_id) AS release_id FROM " +
            role +
            "_store.binding x JOIN analysis_v1.snapshot_member m USING(dataset_id,snapshot_id) LEFT JOIN increment_store.route i USING(dataset_id,snapshot_id,unit_id)) b",
        );
      check(
        start >= 0 &&
          view.includes("increment_store.route") &&
          view.includes(
            links
              ? "USING(dataset_id,snapshot_id,unit_id)"
              : "b.release_id,b.unit_id",
          ),
        "Unsupported routing view " + name,
      );
      yield view;
    }
  }
}

export class Increment {
  readonly c: PoolClient;
  readonly m: Manifest;
  readonly old: string;
  readonly data: z.infer<typeof inventory>;
  constructor(
    c: PoolClient,
    m: Manifest,
    old: string,
    data: z.infer<typeof inventory>,
  ) {
    this.c = c;
    this.m = m;
    this.old = old;
    this.data = data;
  }
  async start(base: string) {
    const {
      c,
      m: { dataset_id: d },
      data,
    } = this;
    await installIncrement(c);
    await c.query("SET LOCAL search_path=pg_catalog,analysis_v1");
    await c.query(
      `CREATE TEMP TABLE delta_input ON COMMIT DROP AS SELECT v->>0 unit_id,(v->>1)::int rev,v->>2 doc,v->>3 projection,v->>4 competition,v->>5 classification_hash,(v->>0)=ANY($2::text[]) changed FROM json_array_elements($1::json) v`,
      [JSON.stringify(data.rows), data.ids],
    );
    const invalid = await c.query(
      `WITH prev AS (SELECT m.unit_id,u.source_revision::int rev,u.source_document_hash doc,u.source_projection_hash projection,g.competition FROM snapshot_member m JOIN unit_revision u USING(dataset_id,unit_id,revision) JOIN game_context g USING(dataset_id,snapshot_id,unit_id,revision) WHERE m.dataset_id=$1 AND m.snapshot_id=$2),
 incoming AS (SELECT unit_id FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$3)
 SELECT 1 FROM delta_input x FULL JOIN prev p USING(unit_id) FULL JOIN incoming n USING(unit_id)
 WHERE x.unit_id IS NULL OR x.changed<>(n.unit_id IS NOT NULL) OR x.rev<p.rev OR
 (x.rev=p.rev AND (x.doc,x.projection) IS DISTINCT FROM (p.doc,p.projection)) OR
 (NOT x.changed AND (x.rev,x.competition) IS DISTINCT FROM (p.rev,p.competition)) LIMIT 1`,
      [d, this.old, base],
    );
    check(!invalid.rowCount, "Missing, replaced or stale delta game");
    await c.query("DISCARD TEMP");
  }
  async route(s: string) {
    const result = await this.c.query(
      `INSERT INTO increment_store.route
 SELECT dataset_id,$1,unit_id,pitch_batch,history_batch,original_batch,raw_batch,archive_batch
 FROM increment_store.batches WHERE dataset_id=$2 AND snapshot_id=$3 AND NOT (unit_id=ANY($4::text[]))`,
      [s, this.m.dataset_id, this.old, this.data.ids],
    );
    check(
      result.rowCount === this.data.rows.length - this.data.ids.length,
      "Missing inherited batches",
    );
  }
  async combine(
    stage: "pitch" | "audit" | "final",
    previous: string,
    global?: string,
  ) {
    const { c, m, old, data } = this,
      d = m.dataset_id;
    const s = fingerprint([
      "increment/1",
      stage,
      old,
      previous,
      global ?? null,
      data.rows,
    ]);
    const args = [d, previous, old, data.ids];
    // Pre-calendar and final snapshots retain every unchanged revision.
    // The audit and evidence validators operate on the changed games alone.
    await c.query(
      `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT dataset_id,unit_id,revision local_rev,snapshot_id origin FROM snapshot_member
 WHERE dataset_id=$1 AND snapshot_id=$2 AND unit_id=ANY($4::text[])
 UNION ALL SELECT dataset_id,unit_id,revision,snapshot_id FROM snapshot_member
 WHERE dataset_id=$1 AND snapshot_id=$3 AND NOT(unit_id=ANY($4::text[])) AND $5::boolean`,
      [...args, stage !== "audit"],
    );
    check(
      (await c.query("SELECT count(*)::int n FROM proposed")).rows[0].n ===
        (stage === "audit" ? data.ids.length : data.rows.length),
      "Unexpected composition inventory",
    );
    await snapshotHeader(c, m, "increment-" + stage, global ?? previous, s);
    if (stage === "pitch") {
      await c.query(
        `INSERT INTO pitch_store.scope SELECT dataset_id,$1,batch FROM pitch_store.scope WHERE dataset_id=$2 AND snapshot_id=$3`,
        [s, d, previous],
      );
      await c.query(
        `INSERT INTO game_context(dataset_id,snapshot_id,unit_id,revision,competition,classification_hash)
 SELECT dataset_id,$1,p.unit_id,local_rev,x.v->>4,x.v->>5 FROM proposed p JOIN json_array_elements($2::json) x(v) ON x.v->>0=p.unit_id`,
        [s, JSON.stringify(data.rows)],
      );
    } else {
      await inherit(
        c,
        d,
        global ?? previous,
        s,
        "audit",
        false,
        stage === "audit",
      );
      await c.query(
        `INSERT INTO game_context SELECT p.dataset_id,$1,p.unit_id,p.local_rev,g.competition,g.venue_id,g.rule_id,g.classification_hash
 FROM proposed p JOIN game_context g USING(dataset_id,unit_id) WHERE g.snapshot_id=$2`,
        [s, global ?? previous],
      );
    }
    if (stage !== "audit") await this.route(s);
    await c.query(
      `INSERT INTO coverage SELECT p.dataset_id,$1,p.unit_id,p.local_rev,k.domain,k.availability,k.completeness,k.population_kind,k.target_count,k.observed_count,k.eligible_count,k.excluded_count,k.reason_code
 FROM proposed p JOIN coverage k USING(dataset_id,unit_id) WHERE k.snapshot_id=p.origin`,
      [s],
    );
    if (stage === "final") {
      for (const role of ["history", "original", "archive", "raw"])
        await c.query(
          "INSERT INTO " +
            role +
            "_store.binding SELECT dataset_id,$1,release_id FROM " +
            role +
            "_store.binding WHERE dataset_id=$2 AND snapshot_id=$3",
          [s, d, previous],
        );
      await c.query(
        `INSERT INTO history_store.link SELECT h.dataset_id,$1,h.unit_id,h.source_revision,h.facts_dataset_id,CASE WHEN h.is_current THEN $1 ELSE h.facts_snapshot_id END,h.facts_revision
 FROM proposed p JOIN game_history h ON (h.dataset_id,h.snapshot_id,h.unit_id)=(p.dataset_id,p.origin,p.unit_id)`,
        [s],
      );
      const result = await c.query(
        `SELECT count(*)::int n FROM game_history h JOIN raw_edition r USING(dataset_id,snapshot_id,unit_id,source_revision,document_hash,projection_hash) JOIN original_scope o USING(dataset_id,snapshot_id,unit_id,source_revision,document_hash,projection_hash)
 WHERE h.dataset_id=$1 AND h.snapshot_id=$2 AND h.is_current AND r.is_current AND o.is_current`,
        [d, s],
      );
      check(
        result.rows[0].n === data.rows.length,
        "Incomplete incremental histories",
      );
    }
    check(
      (
        await c.query(
          "UPDATE current_snapshot SET snapshot_id=$1 WHERE dataset_id=$2 AND snapshot_id=$3",
          [s, d, previous],
        )
      ).rowCount === 1,
      "Concurrent incremental publication",
    );
    await c.query("DISCARD TEMP");
    return s;
  }
}
