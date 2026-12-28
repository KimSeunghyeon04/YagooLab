import { pitchQuery, type PitchPool, type PitchClient, commonHeightRows } from "./pitch-source.js";
import { createHash } from "node:crypto";
import {
  canonicalStringify,
  PITCH_CALIBRATION_PARAMETERS,
  PITCH_REFERENCE_VERSION,
  type AnalysisScope,
} from "@bw/contracts";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { COVERAGE_SUMMARY_VERSION, coverageHash } from "./analysis-coverage-summary.js";
import { analysisGameSelection, analysisScopeParameters } from "./analysis-scope.js";

const heightRowsSchema = Type.Array(
  Type.Object(
    {
      gameId: Type.String(),
      revision: Type.Integer(),
      playerId: Type.Union([Type.String(), Type.Null()]),
      heightCm: Type.Union([Type.Integer(), Type.Null()]),
    },
    { additionalProperties: false },
  ),
);

interface SeasonHeightKeys {
  readonly disciplineHash: string;
  readonly coverageKey: string;
}
const poolKeys = new WeakMap<PitchPool, Map<string, SeasonHeightKeys>>();

export async function seasonBatterHeightKeys(
  client: PitchClient,
  pool: PitchPool,
  scope: AnalysisScope,
  referenceHash: string,
): Promise<SeasonHeightKeys> {
  const params = analysisScopeParameters(scope);
  const fingerprint = client.snapshot.hash;
  const key = canonicalStringify([scope, referenceHash, fingerprint]);
  const cache = poolKeys.get(pool) ?? new Map<string, SeasonHeightKeys>();
  poolKeys.set(pool, cache);
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const { rows } = await pitchQuery(
    client,
    `WITH heights AS (${commonHeightRows} WHERE ${analysisGameSelection(scope).where})
 SELECT r.game_id AS "gameId",r.source_revision AS revision,h.player_id AS "playerId",h.height_cm AS "heightCm" FROM stat_games r
 LEFT JOIN heights h ON r.game_id=h.game_id AND r.source_revision=h.revision WHERE ${analysisGameSelection(scope).where} ORDER BY r.game_id COLLATE "C",h.player_id COLLATE "C"`,
    params,
  );
  const heights = Value.Decode(heightRowsSchema, rows);
  const result = {
    disciplineHash: createHash("sha256")
      .update(
        canonicalStringify({
          referenceHash,
          referenceVersion: PITCH_REFERENCE_VERSION,
          zonePolicy: "frozen-player-height-effective-season-v4",
          heights,
        }),
      )
      .digest("hex"),
    // Coverage's stored key omits the empty-game row and uses a different property name.
    coverageKey: coverageHash({
      version: COVERAGE_SUMMARY_VERSION,
      scope,
      referenceHash,
      heights: heights.flatMap(({ gameId, revision, playerId, heightCm }) =>
        playerId === null ? [] : [{ gameId, revision, playerId, height: heightCm }],
      ),
      calibration: PITCH_CALIBRATION_PARAMETERS,
    }),
  };
  cache.set(key, result);
  if (cache.size > 16) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return result;
}
