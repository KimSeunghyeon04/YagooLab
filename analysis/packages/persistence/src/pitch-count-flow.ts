import {
  commonPaJoin,
  pitchQuery,
  type PitchPool,
  type PitchClient,
  withPitchSnapshot,
  pitchManifest,
  commonPitchFacts,
  selectedPitchGames,
  commonPitchRows,
  commonAppearances,
  commonLastPitches,
} from "./pitch-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  BatterCountFlowResponseSchema,
  BatterCountFlowQuerySchema,
  BatterCountFlowRowSchema,
  canonicalStringify,
  PitchCountFlowQuerySchema,
  PitchCountFlowResponseSchema,
  PitchCountFlowRowSchema,
  pitchOutcomeScope,
  type PitchCountFlowQuery,
  type BatterCountFlowQuery,
} from "@bw/contracts";
import { analyzeBatterCountFlow, analyzePitchCountFlow } from "@bw/game-core";
import { pitchEligibilitySql } from "./analysis-pitch-input.js";
import { readGamePitcherHands } from "./pitcher-hands.js";
import { analysisGameSelection } from "./analysis-scope.js";
import { readAnalysisPlayerIds } from "./pitch-outcomes.js";

export async function readPitchCountFlow(
  pool: PitchPool,
  input: PitchCountFlowQuery,
  pitcherId: string,
) {
  const query = Value.Decode(PitchCountFlowQuerySchema, input);
  const scope = pitchOutcomeScope(query);
  const sample = await withPitchSnapshot(pool, (client) =>
    readCountFlowInput(client, scope, pitcherId, "pitcher"),
  );
  const rows = Value.Decode(Type.Array(PitchCountFlowRowSchema), sample.rows);
  const sourceHash = hashCountFlow({ version: 1, manifest: sample.manifest, pitcherId, rows });
  return Value.Decode(
    PitchCountFlowResponseSchema,
    analyzePitchCountFlow(query, pitcherId, scope, sourceHash, rows),
  );
}

export async function readBatterCountFlow(
  pool: PitchPool,
  input: BatterCountFlowQuery,
  batterId: string,
  includeHand?: boolean,
) {
  const query = Value.Decode(BatterCountFlowQuerySchema, input);
  const scope = pitchOutcomeScope(query);
  const { rows, manifest } = await withPitchSnapshot(pool, async (client) => {
    const sample = await readCountFlowInput(client, scope, batterId, "batter");
    const targets = Value.Decode(batterPitchInputSchema, sample.rows);
    const handFor =
      query.split !== undefined && includeHand !== undefined
        ? await readGamePitcherHands(client, targets)
        : undefined;
    return {
      rows: targets.map(({ pitcherId, ...row }) => ({
        ...row,
        ...(handFor === undefined ? {} : { pitcherHand: handFor({ ...row, pitcherId }) }),
      })),
      manifest: sample.manifest,
    };
  });
  const sourceHash = hashCountFlow({ version: 1, manifest, batterId, rows });
  return Value.Decode(
    BatterCountFlowResponseSchema,
    analyzeBatterCountFlow(query, batterId, scope, sourceHash, rows),
  );
}

const batterPitchInputSchema = Type.Array(
  Type.Object(
    {
      ...BatterCountFlowRowSchema.properties,
      pitcherId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    },
    { additionalProperties: false },
  ),
);

function hashCountFlow(input: Parameters<typeof canonicalStringify>[0]) {
  return createHash("sha256").update(canonicalStringify(input)).digest("hex");
}

async function readCountFlowInput(
  client: PitchClient,
  scope: ReturnType<typeof pitchOutcomeScope>,
  actorId: string,
  role: "pitcher" | "batter",
) {
  const actorColumn = role === "pitcher" ? "pitcher_id" : "batter_id";
  const selection = analysisGameSelection(scope);
  const ids = scope.sample === undefined ? undefined : await readAnalysisPlayerIds(client, actorId);
  const actor = ids === undefined ? "=$5" : "=ANY($5::text[])";

  const header = `WITH selected_games AS MATERIALIZED (${selectedPitchGames(scope)}),${commonPitchFacts},${commonAppearances},${commonPitchRows(`p.actual AND p.${actorColumn}${actor}`, { profile: true, after: true })},
 selected_pitches AS (SELECT * FROM pitch_rows),
 relay AS NOT MATERIALIZED (SELECT e.unit_id AS game_id,e.source_revision::int AS revision,e.event_id,e.event_seq AS event_sequence,e.kind
 FROM analysis_v1.relay_observation e JOIN selected_games r ON e.dataset_id=r.dataset_id AND e.snapshot_id=r.snapshot_id AND e.unit_id=r.game_id AND e.source_revision::int=r.revision)`;
  const result = await pitchQuery(
    client,
    `${header}, selected_pas AS (
        SELECT DISTINCT game_id,revision,plate_appearance_event_id AS pa_id
        FROM selected_pitches WHERE plate_appearance_event_id IS NOT NULL
      ), ${commonLastPitches}, hbp_predecessors AS (
        SELECT pa.game_id,pa.revision,pa.start_event_id,previous.event_id
        FROM selected_pas s JOIN ${"pa_facts"} pa
          ON pa.game_id=s.game_id AND pa.revision=s.revision AND pa.start_event_id=s.pa_id
        JOIN ${"relay"} ending
          ON ending.game_id=pa.game_id AND ending.revision=pa.revision AND ending.event_id=pa.end_event_id
          AND ending.kind='plate_result'
        CROSS JOIN LATERAL (
          SELECT prior.event_id,prior.kind FROM ${"relay"} prior
          WHERE prior.game_id=ending.game_id AND prior.revision=ending.revision
            AND prior.event_sequence<ending.event_sequence
            AND prior.kind NOT IN ('review','administrative')
          ORDER BY prior.event_sequence DESC LIMIT 1
        ) previous
        WHERE pa.completed AND pa.result='hit_by_pitch' AND previous.kind='pitch'
      )
      SELECT p.game_id AS "gameId",p.revision,p.pitch_id AS "pitchId",p.pitch_type AS "pitchType",
        ${"p.effective_stance"} AS stance,p.before_balls AS balls,p.before_strikes AS strikes,
        p.after_balls AS "afterBalls",p.after_strikes AS "afterStrikes",p.pitch_call AS "pitchCall",
        p.in_play AS "inPlay",${pitchEligibilitySql} AS eligible,
        ${role === "batter" ? 'p.swing,p.pitcher_id AS "pitcherId",' : ""}
        CASE WHEN pa.completed THEN
          CASE WHEN pa.result='hit_by_pitch' THEN
            CASE WHEN hbp.event_id=p.pitch_id AND p.inning=pa.inning AND p.half=pa.half
              AND p.batter_id=pa.batter_id AND p.pitcher_id=pa.pitcher_id
              AND p.pitch_call IN ('ball','hit_by_pitch') THEN pa.result END
          WHEN q.pitch_id=p.pitch_id THEN pa.result END
        END AS "terminalResult"
      FROM selected_pitches p
      ${commonPaJoin}
      LEFT JOIN last_pitches q
        ON q.game_id=pa.game_id AND q.revision=pa.revision AND q.plate_appearance_event_id=pa.start_event_id
      LEFT JOIN hbp_predecessors hbp
        ON hbp.game_id=pa.game_id AND hbp.revision=pa.revision AND hbp.start_event_id=pa.start_event_id
      ${""}
      ${""}
      ORDER BY p.game_id COLLATE "C",p.pitch_sequence`,
    [...selection.parameters, ids ?? actorId],
  );
  return {
    rows: result.rows,
    manifest: await pitchManifest(client, scope),
  };
}
