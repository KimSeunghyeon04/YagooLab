import { checkPitchReferences } from "./model-reference.js";
import { modelFacts } from "./model-facts.js";
import {
  type PitchPool,
  pitchQuery,
  selectedPitchGames,
  commonPitchFacts,
  commonPitchRows,
  commonAppearances,
  commonPaJoin,
  withPitchSnapshot,
  pitchManifest,
} from "./pitch-source.js";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { createHash } from "node:crypto";
import {
  PitchSequenceQuerySchema,
  PitchSequenceRowSchema,
  PitchSequenceResponseSchema,
  resolveAnalysisScope,
  canonicalStringify,
  type PitchReleaseGroup,
  type PitchSequenceQuery,
} from "@bw/contracts";
import { analyzePitchSequences, estimatePitchReleases } from "@bw/game-core";
import {
  pitchReferenceScope,
  readSeasonPitchReleaseRows,
  type PitchAnalysisRow,
} from "./pitch-trajectory-input.js";
import { analysisScopeParameters } from "./analysis-scope.js";
import { pitchGeometrySql, pitchEligibilitySql } from "./analysis-pitch-input.js";
export class PitchSequenceRepository {
  public constructor(
    private readonly pool: PitchPool,
    private readonly estimateReleases: (
      rows: readonly PitchAnalysisRow[],
    ) => Promise<PitchReleaseGroup[]> = async (rows) => estimatePitchReleases(rows),
  ) {}
  public async analyze(input: PitchSequenceQuery, pitcherId: string) {
    const query = Value.Decode(PitchSequenceQuerySchema, input),
      { season, balls, strikes, pitchType, stance, cohort, previousType, ...options } = query;
    void balls;
    void strikes;
    void pitchType;
    void stance;
    void cohort;
    void previousType;
    const scope = resolveAnalysisScope({ season, ...options }, "regular");
    return withPitchSnapshot(this.pool, async (client, release) => {
      await checkPitchReferences(client, season, season, scope.competition, false);
      const sampleHash = await pitchManifest(client, scope);
      const releaseScope = pitchReferenceScope(scope);
      const releaseHash =
        scope.dateFrom === null && scope.dateTo === null
          ? sampleHash
          : await pitchManifest(client, releaseScope);
      const sourceHash = createHash("sha256")
        .update(canonicalStringify({ sampleHash, releaseHash, timing: "50ft-v1" }))
        .digest("hex");

      const result = await pitchQuery(
        client,
        `WITH ${sequenceGames(
          scope,
        )} SELECT p.game_id AS "gameId",p.revision,to_char(p.game_date,'YYYY-MM-DD') AS "gameDate",p.stadium,p.pitch_id AS "pitchId",p.pitch_sequence AS "pitchSequence",p.plate_appearance_event_id AS "paId",
    p.pitcher_id AS "pitcherId",p.batter_id AS "batterId",p.pitch_type AS "pitchType",p.stance,p.before_balls AS balls,p.before_strikes AS strikes,p.actual,p.pitch_call AS "pitchCall",p.swing,p.whiff,p.called_strike AS "calledStrike",
    ${pitchEligibilitySql} AS eligible,
    EXISTS(SELECT 1 FROM ${"changes"} s WHERE s.game_id=p.game_id AND s.revision=p.revision AND s.event_sequence>p.previous_event_sequence AND s.event_sequence<p.event_sequence
     AND (s.incoming_player_id IN (p.pitcher_id,p.batter_id) OR s.outgoing_player_id IN (p.pitcher_id,p.batter_id))) AS "interveningChange",
    p.tracking_id AS "trackingId",${"p.supported"} AS supported,${pitchGeometrySql}
    FROM ordered p ${""}
    ${commonPaJoin}
    ORDER BY p.game_id COLLATE "C",p.pitch_sequence`,
        [...analysisScopeParameters(scope), pitcherId],
      );
      const releaseRows = await readSeasonPitchReleaseRows(client, releaseScope, pitcherId);
      await release();
      const rows = Value.Decode(Type.Array(PitchSequenceRowSchema), result.rows);
      const groups = await this.estimateReleases(releaseRows);
      return Value.Decode(
        PitchSequenceResponseSchema,
        analyzePitchSequences(query, pitcherId, scope, sourceHash, rows, groups),
      );
    });
  }
}

// Include the other pitchers and non-pitches in each selected game so lag()
// preserves boundaries across substitutions and automatic calls.
function sequenceGames(scope: Parameters<typeof selectedPitchGames>[0]) {
  return `selected_games AS MATERIALIZED (${selectedPitchGames(scope, "EXISTS(SELECT 1 FROM analysis_v1.pitch own WHERE own.dataset_id=r.dataset_id AND own.unit_id=r.game_id AND own.revision=r.revision AND own.pitcher_id=$5)")}),
 games AS (SELECT * FROM selected_games),
 ${commonPitchFacts},${commonAppearances},${commonPitchRows("true")},
 events AS MATERIALIZED (${modelFacts("play_event", "event_id,event_seq AS event_sequence")}),
 substitutions AS MATERIALIZED (${modelFacts("substitution", "event_id,incoming_player_id,outgoing_player_id")}),
 changes AS MATERIALIZED (SELECT * FROM substitutions JOIN events USING(game_id,revision,event_id)),
 ordered AS (
 SELECT p.*,e.event_sequence,lag(e.event_sequence) OVER(PARTITION BY p.game_id,p.revision ORDER BY p.pitch_sequence) AS previous_event_sequence
 FROM pitch_rows p JOIN events e ON e.game_id=p.game_id AND e.revision=p.revision AND e.event_id=p.pitch_id)`;
}
