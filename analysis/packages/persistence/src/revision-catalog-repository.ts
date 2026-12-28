import {
  DatabaseGameCatalogItemSchema,
  ReplayCatalogCalendarSchema,
  ReplayCatalogPageSchema,
  type ReplayCatalogQuery,
} from "@bw/contracts";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { CommonReader } from "./statistics-source.js";
const replayGameOrder = `date_trunc('milliseconds',g.updated_at) DESC,g.game_date DESC,g.game_id DESC`;
const catalogColumns = `g.game_id AS "gameId",g.season,'database' AS authority,
  to_char(g.game_date,'YYYY-MM-DD') AS "gameDate",g.revision AS "currentRevision",
  c.revision_count AS "revisionCount",
  to_char(g.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",
  0 AS "blockingFindings",g.warning_count AS "warningFindings",
  g.away_id AS "awayTeamId",g.away_name AS "awayName",g.home_id AS "homeTeamId",g.home_name AS "homeName"`;
const catalogRowsSchema = Type.Array(DatabaseGameCatalogItemSchema);

function decodeCatalogRows(rows: readonly Record<string, unknown>[]) {
  return Value.Decode(
    catalogRowsSchema,
    rows.map((row) => {
      const { awayTeamId, awayName, homeTeamId, homeName, ...game } = row;
      return {
        ...game,
        teams: {
          away: { teamId: awayTeamId, name: awayName },
          home: { teamId: homeTeamId, name: homeName },
        },
      };
    }),
  );
}

function replayCatalog(source: CommonReader, offset: number) {
  const scope = `dataset_id=$${offset + 1} AND snapshot_id=$${offset + 2}`;
  return {
    pool: source.raw,
    params: [source.snapshot.dataset, source.snapshot.id],
    games: `SELECT h.unit_id AS game_id,h.source_revision::integer AS revision,e.season,e.official_date AS game_date,
      h.sealed_at AS updated_at,v.warning_count,h.revision_count,
      a.team_id AS away_id,a.display_name AS away_name,b.team_id AS home_id,b.display_name AS home_name
      FROM (SELECT *, (count(*) OVER (PARTITION BY unit_id))::integer AS revision_count
            FROM analysis_v1.game_history WHERE ${scope}) h
      JOIN analysis_v1.game e ON e.dataset_id=h.facts_dataset_id AND e.unit_id=h.unit_id AND e.revision=h.facts_revision
      JOIN analysis_v1.source_run v ON v.dataset_id=h.facts_dataset_id AND v.unit_id=h.unit_id AND v.revision=h.facts_revision AND v.source_revision=h.source_revision
      JOIN analysis_v1.game_team a ON a.dataset_id=h.facts_dataset_id AND a.unit_id=h.unit_id AND a.revision=h.facts_revision AND a.side='away'
      JOIN analysis_v1.game_team b ON b.dataset_id=h.facts_dataset_id AND b.unit_id=h.unit_id AND b.revision=h.facts_revision AND b.side='home'
      WHERE h.is_current`,
    count: "g.revision_count",
  };
}
export async function readReplayCatalogPage(source: CommonReader, query: ReplayCatalogQuery) {
  const { pool, games: catalog, count, params } = replayCatalog(source, 6);
  const page = query.page ?? 1;
  const limit = query.limit ?? 50;
  const { rows } = await pool.query<Record<string, unknown>>(
    `WITH catalog AS ${"MATERIALIZED"} (
      ${catalog}
    ), filtered AS (
      SELECT g.* FROM catalog g
      WHERE ($1::integer IS NULL OR g.season=$1)
        AND ($2::date IS NULL OR g.game_date=$2)
        AND ($3='' OR EXISTS (
          SELECT 1 FROM unnest(ARRAY[g.game_id,g.season::text,to_char(g.game_date,'YYYY-MM-DD'),
            g.away_name,g.home_name]) field
          WHERE strpos(lower(field COLLATE "ko-x-icu"),$3)>0
        ))
    ), page AS (
      SELECT g.*,false AS selected FROM filtered g
      ORDER BY ${replayGameOrder} LIMIT $4 OFFSET $5
    ), selected AS (
      SELECT g.*,true AS selected FROM catalog g
      WHERE $6::text IS NULL OR g.game_id=$6
      ORDER BY ${replayGameOrder} LIMIT 1
    ), totals AS (
      SELECT count(*)::integer AS total FROM filtered
    )
    SELECT totals.total,g.selected,${catalogColumns}
    FROM totals LEFT JOIN (SELECT * FROM page UNION ALL SELECT * FROM selected) g ON TRUE
    LEFT JOIN LATERAL (
      SELECT ${count}
    ) c ON TRUE
    ORDER BY g.selected,${replayGameOrder}`,
    [
      query.season ?? null,
      query.gameDate ?? null,
      (query.search ?? "").trim().toLocaleLowerCase("ko-KR"),
      limit,
      (page - 1) * limit,
      query.selectedGameId ?? null,
      ...params,
    ],
  );
  const games: Record<string, unknown>[] = [];
  const selection: Record<string, unknown>[] = [];
  for (const { total, selected, ...game } of rows) {
    void total;
    if (game.gameId === null) continue;
    (selected === true ? selection : games).push(game);
  }
  return Value.Decode(ReplayCatalogPageSchema, {
    games: decodeCatalogRows(games),
    selectedGame: decodeCatalogRows(selection)[0] ?? null,
    total: rows[0]?.total,
    page,
    limit,
  });
}

export async function readReplayCatalogCalendar(source: CommonReader) {
  const { pool, games, params } = replayCatalog(source, 0);
  const { rows } = await pool.query(
    `SELECT g.season,to_char(g.game_date,'YYYY-MM-DD') AS "gameDate",count(*)::integer AS count
     FROM (${games}) g
     GROUP BY g.season,g.game_date ORDER BY g.season DESC,g.game_date`,
    params,
  );
  return Value.Decode(ReplayCatalogCalendarSchema, rows);
}
