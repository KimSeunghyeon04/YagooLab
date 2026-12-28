import { leagueRules } from "@bw/game-core";
import type { CommonReader } from "./statistics-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  canonicalStringify,
  parseAnalysisSample,
  resolveAnalysisScope,
  type AnalysisSampleCondition,
  type AnalysisScope,
} from "@bw/contracts";

// Only game selection is shared. Each consumer owns its grain, eligibility and reference period.
// This fragment always uses alias r and parameters 1–4; feature parameters start at 5.
const competitionAndDates = `r.competition=$2
  AND ($3::date IS NULL OR r.game_date >= $3::date) AND ($4::date IS NULL OR r.game_date <= $4::date)`;
export const ANALYSIS_GAME_WHERE = `r.season=$1 AND ${competitionAndDates}`;
export const OPTIONAL_SEASON_ANALYSIS_GAME_WHERE = `($1::integer IS NULL OR r.season=$1) AND ${competitionAndDates}`;
export function analysisScopeParameters(scope: AnalysisScope) {
  return [scope.season, scope.competition, scope.dateFrom, scope.dateTo];
}

/** Keep reserved scope parameters 1–4, with condition values bound as JSON in slot 3. */
export function analysisGameSelection(scope: AnalysisScope) {
  if (scope.sample === undefined)
    return {
      where: ANALYSIS_GAME_WHERE,
      parameters: analysisScopeParameters(scope),
    };
  if (scope.sample === "career")
    return {
      where: OPTIONAL_SEASON_ANALYSIS_GAME_WHERE,
      parameters: [null, scope.competition, scope.dateFrom, scope.dateTo],
    };
  const values: (number[] | string)[] = [];
  function conditionSql(condition: AnalysisSampleCondition): string {
    if (condition.kind === "season") {
      const index = values.push(condition.years) - 1;
      return `r.season IN (SELECT value::integer FROM jsonb_array_elements_text($3::jsonb->${index}))`;
    }
    if (condition.kind === "date") {
      const index = values.push(condition.date) - 1;
      return `r.game_date ${condition.operator} ($3::jsonb->>${index})::date`;
    }
    return `(${condition.terms.map(conditionSql).join(condition.kind === "and" ? " AND " : " OR ")})`;
  }
  const where = `($1::integer IS NULL OR r.season=$1) AND r.competition=$2
    AND ($4::date IS NULL OR r.game_date<=$4) AND ${conditionSql(parseAnalysisSample(scope.sample))}`;
  return {
    where,
    parameters: [null, scope.competition, JSON.stringify(values), null],
  };
}
const sourceSchema = Type.Object(
  {
    gameId: Type.String(),
    revision: Type.Integer(),
    documentHash: Type.String(),
    competition: Type.String(),
    datasetHash: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
const sourceListSchema = Type.Array(sourceSchema);
const datasetListSchema = Type.Array(
  Type.Object({ hash: Type.String() }, { additionalProperties: false }),
);
const regularModelScopeRowsSchema = Type.Array(
  Type.Object(
    {
      season: Type.Integer(),
      sources: sourceListSchema,
      anchor: Type.Union([Type.String(), Type.Null()]),
    },
    { additionalProperties: false },
  ),
);
export const ANALYSIS_SOURCE_COLUMNS = `r.game_id AS "gameId",r.revision,
  r.document_hash AS "documentHash",r.competition,r.competition_dataset_hash AS "datasetHash"`;

export interface RegularModelScopeHash {
  readonly season: number;
  readonly hash: string;
}

export async function readRegularModelScopeHashes(
  client: CommonReader,
  through: number,
): Promise<RegularModelScopeHash[]> {
  const lastSeason = Math.floor(through + 1);
  if (lastSeason < leagueRules().first) return [];
  const reader: Pick<CommonReader, "query"> = client;
  const { rows } = await reader.query<Record<string, unknown>>(
    `SELECT s.season,g.sources,d.regular_model_dataset_hash AS anchor
    FROM generate_series(${leagueRules().first},$1::integer) s(season)
    CROSS JOIN LATERAL (
      SELECT COALESCE(json_agg(source ORDER BY source."gameId" COLLATE "C"),'[]'::json) AS sources
      FROM (
        SELECT ${ANALYSIS_SOURCE_COLUMNS} FROM ${`(SELECT game_id,source_revision AS revision,season,competition,document_hash,competition_dataset_hash FROM stat_games)`} r
        WHERE r.season=s.season AND r.competition='regular'
      ) source
    ) g
    LEFT JOIN ${"stat_calendar"} d ON d.season=s.season
    ORDER BY s.season`,
    [lastSeason],
  );
  return Value.Decode(regularModelScopeRowsSchema, rows).map(({ season, sources, anchor }) => {
    const scope = resolveAnalysisScope({ season, competition: "regular" });
    // The v1 model fingerprint stays stable across nonregular dataset adoptions.
    const modelSources = sources.map((row) => ({ ...row, datasetHash: anchor }));
    const dataset = anchor === null ? [] : [{ hash: anchor }];
    return { season, hash: analysisManifestHash(scope, modelSources, dataset) };
  });
}

export function analysisManifestHash(scope: AnalysisScope, sources: unknown, dataset: unknown) {
  return buildAnalysisManifest(scope, sources, dataset).manifest;
}

export function buildAnalysisManifest(scope: AnalysisScope, sources: unknown, dataset: unknown) {
  const parsedSources = Value.Decode(sourceListSchema, sources);
  const manifest = createHash("sha256")
    .update(
      canonicalStringify({
        version: 1,
        scope,
        sources: parsedSources,
        dataset: Value.Decode(datasetListSchema, dataset),
      }),
    )
    .digest("hex");
  return { sources: parsedSources, manifest };
}
