import { withCommonSnapshot } from "./statistics-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Pool } from "pg";
import { canonicalStringify } from "@bw/contracts";

function seasonSources(records: unknown) {
  const rows = Value.Decode(
    Type.Array(
      Type.Object(
        {
          season: Type.Integer({ minimum: 1000, maximum: 2200 }),
          gameId: Type.String(),
          revision: Type.Integer(),
          documentHash: Type.String(),
          competitionHash: Type.Union([Type.String(), Type.Null()]),
          competition: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
    records,
  );
  const grouped = new Map<number, typeof rows>();
  for (const row of rows) {
    const values = grouped.get(row.season) ?? [];
    values.push(row);
    grouped.set(row.season, values);
  }
  return [...grouped].map(([season, games]) => ({
    season,
    sourceHash: createHash("sha256")
      .update(
        canonicalStringify(
          games.map(({ gameId, revision, documentHash }) => ({ gameId, revision, documentHash })),
        ),
      )
      .digest("hex"),
    competitionHash: games[0]?.competitionHash ?? null,
    unclassified: games.filter((game) => game.competition === "unknown").length,
  }));
}

/** Official classification is part of the published snapshot. No acquisition or adoption here. */
export class CommonSeasonRepository {
  private cache?: { hash: string; rows: ReturnType<typeof seasonSources> };
  constructor(private readonly source: { pool: Pool; datasetId: string }) {}
  async seasons() {
    return withCommonSnapshot(this.source, async (reader) => {
      const { hash } = reader.snapshot;
      if (this.cache?.hash !== hash) {
        const result =
          await reader.query(`SELECT season,game_id AS "gameId",source_revision AS revision,document_hash AS "documentHash",
       competition_dataset_hash AS "competitionHash",competition FROM stat_games ORDER BY season,game_id COLLATE "C"`);
        this.cache = { hash, rows: seasonSources(result.rows) };
      }
      return this.cache.rows.map((row) => ({ ...row, snapshotHash: hash }));
    });
  }
}
