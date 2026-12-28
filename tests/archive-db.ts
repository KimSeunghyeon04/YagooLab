import { testRaw } from "./raw-db.ts";
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import { hash } from "../src/analysis-profile.ts";
import { importArchive } from "../src/archive-publish.ts";

export async function testArchive(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
) {
  const game = {
    unit_id: "g",
    revision: 7,
    document_hash: hash("doc"),
    projection_hash: hash("proj"),
  };
  function write(games = [game]) {
    const raw = JSON.stringify({ games, layers: [] }) + "\n";
    const header = {
      contract_version: "analysis_v1",
      profile: "game-archive/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      content_hash: hash(raw),
    };
    writeFileSync(join(dir, "archive.json"), raw);
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...header,
        release_id: hash(JSON.stringify(header)),
        acquired_at: "2026-01-01T00:00:00.000Z",
      }) + "\n",
    );
  }
  write([game, game]);
  await assert.rejects(importArchive(pool, dir, prior), /Duplicate/);
  write([{ ...game, revision: 6 }]);
  await assert.rejects(importArchive(pool, dir, prior), /matching original/);
  write([{ ...game, projection_hash: hash("stale") }]);
  await assert.rejects(importArchive(pool, dir, prior), /matching original/);
  write();
  const r = await importArchive(pool, dir, prior);
  assert.equal(r.archived, 0);
  assert.equal(
    (await importArchive(pool, dir, prior, true)).snapshot_id,
    r.snapshot_id,
  );
  assert.equal((await importArchive(pool, dir, prior)).known, true);
  assert.deepEqual(
    (
      await pool.query(
        `SELECT source_revision,is_current,facts_snapshot_id,warning_count,end_reason,end_basis,schedule_id
 FROM edition_context WHERE dataset_id=$1 AND snapshot_id IN ($2,$3)`,
        [d, prior, r.snapshot_id],
      )
    ).rows,
    [
      {
        source_revision: 7,
        is_current: true,
        facts_snapshot_id: r.snapshot_id,
        warning_count: 1,
        end_reason: "called_game",
        end_basis: "explicit",
        schedule_id: "s",
      },
    ],
  );
  await assert.rejects(
    pool.query("UPDATE archive_store.binding SET release_id=release_id"),
    /sealed relation/,
  );
  await testRaw(pool, dir, d, r.snapshot_id);
}
