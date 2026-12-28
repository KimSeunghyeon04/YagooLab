import type { Pool, PoolClient } from "pg";
import { Increment, selection } from "./increment.ts";
import { join } from "node:path";
import { transaction } from "./store.ts";
import { check } from "./facts.ts";
import { manifest } from "./analysis-profile.ts";
import { loadBase } from "./analysis-load.ts";
import { flowManifest, stageFlow } from "./flow-stage.ts";
import { pitchManifest, stagePitchBundle } from "./pitch-stage.ts";
import { importFlow } from "./flow-publish.ts";
import { importPitches } from "./pitch-publish.ts";
import { importCalendar } from "./calendar-publish.ts";
import { importIdentity } from "./identity-publish.ts";
import { importReference } from "./reference-publish.ts";
import { importAudit } from "./audit-publish.ts";
import { importHistory } from "./history-publish.ts";
import { importOriginal } from "./original-publish.ts";
import { importArchive } from "./archive-publish.ts";
import { importRaw } from "./raw-publish.ts";

export async function publishedHead(c: PoolClient, dataset: string) {
  const snapshot: string =
    (
      await c.query(
        "SELECT snapshot_id FROM analysis_v1.current_snapshot WHERE dataset_id=$1",
        [dataset],
      )
    ).rows[0]?.snapshot_id ?? "empty";
  const complete =
    snapshot !== "empty" &&
    !!(await c.query("SELECT to_regclass('raw_store.binding') installed"))
      .rows[0].installed &&
    (
      await c.query(
        "SELECT 1 FROM raw_store.binding WHERE dataset_id=$1 AND snapshot_id=$2",
        [dataset, snapshot],
      )
    ).rowCount === 1;
  const games = (
    await c.query({
      rowMode: "array",
      text: `SELECT m.unit_id,u.source_revision::int,u.source_document_hash,u.source_projection_hash,g.competition,g.classification_hash
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.unit_revision u USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.game_context g USING(dataset_id,snapshot_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 ORDER BY m.unit_id COLLATE "C"`,
      values: [dataset, snapshot],
    })
  ).rows;
  return { snapshot, complete, games };
}

// The same connection owns every stage, including historical sub-publications.
// Intermediate pointers, partitions and supporting tables become visible together.
export async function publishBundle(pool: Pool, dir: string, expected: string) {
  const path = (role: string) => join(dir, role);
  const { m } = manifest(path("base"));
  const d = m.dataset_id;
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [d]);
    const before = await publishedHead(c, d);
    check(before.snapshot === expected, "Publication changed during export");
    const base = await loadBase(c, path("base"), "import", expected);
    check(base, "No imported games");
    const patch = selection(dir);
    const inc = patch ? new Increment(c, m, expected, patch) : undefined;
    if (inc) {
      check(before.complete, "Delta needs a complete publication");
      await inc.start(base.snapshot_id);
    } else if (before.snapshot !== "empty") {
      const invalid = await c.query(
        `SELECT old.unit_id FROM analysis_v1.snapshot_member old
 JOIN analysis_v1.unit_revision u USING(dataset_id,unit_id,revision)
 LEFT JOIN (SELECT * FROM analysis_v1.snapshot_member JOIN analysis_v1.unit_revision USING(dataset_id,unit_id,revision)
 WHERE dataset_id=$1 AND snapshot_id=$3) n ON n.unit_id=old.unit_id
 WHERE old.dataset_id=$1 AND old.snapshot_id=$2 AND
 (n.unit_id IS NULL OR n.source_revision::int<u.source_revision::int OR (n.source_revision=u.source_revision AND
 (n.source_document_hash,n.source_projection_hash) IS DISTINCT FROM (u.source_document_hash,u.source_projection_hash))) LIMIT 1`,
        [d, expected, base.snapshot_id],
      );
      check(!invalid.rowCount, "Refusing to drop or rewind published games");
    }
    let previous = base.snapshot_id;
    let globalSnapshot: string | undefined;
    const steps = {
      flow: importFlow,
      pitch: importPitches,
      calendar: importCalendar,
      identity: importIdentity,
      reference: importReference,
      audit: importAudit,
      history: importHistory,
      original: importOriginal,
      archive: importArchive,
      raw: importRaw,
    };
    for (const [role, load] of Object.entries(steps)) {
      const folder = path(role);
      console.log("Publishing", role);
      if (role === "flow") await stageFlow(c, folder, flowManifest(folder));
      if (role === "pitch")
        await stagePitchBundle(c, folder, pitchManifest(folder));
      if (inc && role === "calendar")
        previous = await inc.combine("pitch", previous);
      if (inc && role === "audit") {
        globalSnapshot = previous;
        previous = await inc.combine("audit", previous);
      }
      const shared = ["calendar", "identity", "reference"].includes(role);
      const result = await load(c, folder, previous, false, inc?.old);
      if (inc && shared) await inc.route(result.snapshot_id);
      check(
        result.dataset_id === d &&
          result.games === (shared && patch ? patch.rows.length : base.games),
        "Inconsistent " + role + " inventory",
      );
      previous = result.snapshot_id;
      await c.query("DISCARD TEMP");
    }
    if (inc) previous = await inc.combine("final", previous, globalSnapshot);
    const after = await publishedHead(c, d);
    if (patch)
      check(
        JSON.stringify(after.games) === JSON.stringify(patch.rows),
        "Delta does not match source inventory",
      );
    check(
      after.complete &&
        after.snapshot === previous &&
        after.games.length === (patch?.rows.length ?? base.games),
      "Incomplete publication",
    );
    return {
      dataset: d,
      snapshot: previous,
      games: after.games.length,
      transferred: base.games,
      previous: expected,
    };
  });
}
