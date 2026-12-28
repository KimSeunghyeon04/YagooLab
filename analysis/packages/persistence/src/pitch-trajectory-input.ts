import { baselineType } from "@bw/game-core";
import {
  type PitchClient,
  commonPitchFacts,
  selectedPitchGames,
  commonPitchRows,
} from "./pitch-source.js";
import { resolveAnalysisScope, type AnalysisScope } from "@bw/contracts";
import { Type, type Static } from "@sinclair/typebox";
import { TypeCompiler } from "@sinclair/typebox/compiler";
import { analysisScopeParameters } from "./analysis-scope.js";

const numberOrNull = Type.Union([Type.Number(), Type.Null()]);
const textOrNull = Type.Union([Type.String(), Type.Null()]);
const rowSchema = Type.Object(
  {
    gameId: Type.String(),
    revision: Type.Integer(),
    pitchId: Type.String(),
    gameDate: Type.String(),
    gameFinal: Type.Optional(Type.Boolean()),
    pitcherId: Type.String(),
    stadium: textOrNull,
    parkId: Type.Optional(textOrNull),
    stance: textOrNull,
    balls: Type.Integer({ minimum: 0, maximum: 3 }),
    strikes: Type.Integer({ minimum: 0, maximum: 2 }),
    pitchType: textOrNull,
    speedKph: numberOrNull,
    swing: Type.Boolean(),
    whiff: Type.Boolean(),
    trackingId: textOrNull,
    supported: Type.Boolean(),
    x0: numberOrNull,
    y0: numberOrNull,
    z0: numberOrNull,
    vx0: numberOrNull,
    vy0: numberOrNull,
    vz0: numberOrNull,
    ax: numberOrNull,
    ay: numberOrNull,
    az: numberOrNull,
    crossPlateY: numberOrNull,
  },
  { additionalProperties: false },
);
export type PitchAnalysisRow = Static<typeof rowSchema>;
// A season contains hundreds of thousands of these rows. Compile the same strict
// boundary check once instead of interpreting its schema for every pitch.
const pitchRowValidator = TypeCompiler.Compile(rowSchema);

export function decodePitchAnalysisRow(row: unknown): PitchAnalysisRow {
  if (!pitchRowValidator.Check(row)) throw new Error("Invalid pitch analysis tracking row");
  return row;
}
const trajectoryColumns = ["x0", "y0", "z0", "vx0", "vy0", "vz0", "ax", "ay", "az", "cross_plate_y"]
  .map(
    (column) =>
      `CASE WHEN t.${column} > '-Infinity'::double precision AND t.${column} < 'Infinity'::double precision THEN t.${column} ELSE NULL END AS "${column === "cross_plate_y" ? "crossPlateY" : column}"`,
  )
  .join(",");

export function pitchReferenceScope(scope: AnalysisScope): AnalysisScope {
  return { ...scope, dateFrom: null, dateTo: null };
}

export async function readPitchRows(
  client: PitchClient,
  season: number,
  pitcherId: string | null,
  allPitchTypes = false,
  scope: AnalysisScope = resolveAnalysisScope({ season }),
  finalOnly = false,
): Promise<PitchAnalysisRow[]> {
  {
    const predicate =
      "p.actual AND ($5::text IS NULL OR p.pitcher_id=$5)" +
      (allPitchTypes || pitcherId !== null ? "" : ` AND p.pitch_type=$6`);
    const { rows } = await client.query(
      `WITH selected_games AS MATERIALIZED (${selectedPitchGames(scope, finalOnly ? "r.game_status='final'" : undefined)}),
 ${commonPitchFacts},${commonPitchRows(predicate)}
 SELECT t.game_id AS "gameId",t.revision,t.pitch_id AS "pitchId",to_char(t.game_date,'YYYY-MM-DD') AS "gameDate",
 (t.game_status='final') AS "gameFinal",t.pitcher_id AS "pitcherId",t.pitch_type AS "pitchType",t.speed_kph AS "speedKph",
 t.tracking_id AS "trackingId",t.stadium,t.venue_id AS "parkId",t.stance,t.before_balls AS balls,t.before_strikes AS strikes,t.swing,t.whiff,t.supported,${trajectoryColumns}
 FROM pitch_rows t ORDER BY t.game_id COLLATE "C",t.pitch_sequence`,
      [
        ...analysisScopeParameters(scope),
        pitcherId,
        ...(!allPitchTypes && pitcherId === null ? [baselineType()] : []),
      ],
    );
    return rows.map(decodePitchAnalysisRow);
  }
}

export function readSeasonPitchReleaseRows(
  client: PitchClient,
  scope: AnalysisScope,
  pitcherId: string | null,
) {
  return readPitchRows(client, scope.season, pitcherId, false, pitchReferenceScope(scope), true);
}
