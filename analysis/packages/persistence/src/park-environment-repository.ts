import { leagueRules } from "@bw/game-core";
import { modelFacts, currentModelGames } from "./model-facts.js";
import {
  type PitchPool,
  type PitchClient,
  pitchQuery,
  withPitchSnapshot,
  pitchManifest,
} from "./pitch-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  ParkEnvironmentRowSchema,
  ParkEnvironmentResponseSchema,
  canonicalStringify,
  resolveAnalysisScope,
  type AnalysisScope,
  type AnalysisScopeQuery,
  type ParkEnvironmentRow,
  type ParkEnvironmentModel,
} from "@bw/contracts";
import { analyzeParkEnvironment } from "@bw/game-core";
import {
  readRegularModelScopeHashes,
  type RegularModelScopeHash,
  ANALYSIS_GAME_WHERE,
  analysisScopeParameters,
} from "./analysis-scope.js";
export class ParkEnvironmentRepository {
  public constructor(private readonly pool: PitchPool) {}
  public async read(
    query: AnalysisScopeQuery,
    model: ParkEnvironmentModel | null = null,
    modelHash: string | null = null,
  ) {
    const scope = resolveAnalysisScope(query, "regular");
    return withPitchSnapshot(this.pool, async (client, release) => {
      const hash = await pitchManifest(client, scope),
        rows = await readParkRows(client, scope);
      if (
        model !== null &&
        (model.trainedThrough !== scope.season - 1 ||
          model.sourceHash !== parkTrainingHash(await parkManifest(client, model.trainedThrough)))
      ) {
        model = null;
        modelHash = null;
      }
      await release();
      return Value.Decode(
        ParkEnvironmentResponseSchema,
        analyzeParkEnvironment(scope, hash, rows, model, modelHash),
      );
    });
  }
  public async training(through: number, signal?: AbortSignal) {
    if (!Number.isInteger(through) || through < 1000 || through > 2199)
      throw new Error("Invalid training season");
    return withPitchSnapshot(this.pool, async (client, release) => {
      const manifest = await parkManifest(client, through),
        rows: ParkEnvironmentRow[] = [];
      for (let season = leagueRules().first; season <= through + 1; season++) {
        signal?.throwIfAborted();
        rows.push(
          ...(await readParkRows(client, resolveAnalysisScope({ season, competition: "regular" }))),
        );
      }
      await release();
      return { manifest, rows };
    });
  }
}
export async function parkManifest(
  client: PitchClient,
  through: number,
  sharedScopeHashes?: RegularModelScopeHash[],
) {
  const seasons = sharedScopeHashes ?? (await readRegularModelScopeHashes(client, through));
  const games = Value.Decode(
    Type.Array(
      Type.Object(
        { gameId: Type.String(), revision: Type.Integer(), documentHash: Type.String() },
        { additionalProperties: false },
      ),
    ),
    (
      await pitchQuery(
        client,
        `SELECT game_id AS "gameId",revision,document_hash AS "documentHash" FROM ${`(${currentModelGames}) g`} WHERE competition='regular' AND season BETWEEN ${leagueRules().first} AND $1 ORDER BY game_id COLLATE "C"`,
        [through + 1],
      )
    ).rows,
  );
  return { version: 1 as const, through, seasons, games };
}
export const parkTrainingHash = (
  manifest: Awaited<ReturnType<ParkEnvironmentRepository["training"]>>["manifest"],
) => createHash("sha256").update(canonicalStringify(manifest)).digest("hex");
async function readParkRows(
  client: PitchClient,
  scope: AnalysisScope,
): Promise<ParkEnvironmentRow[]> {
  const result = await pitchQuery(
    client,
    `WITH ${commonParkGames}, pas AS (
    SELECT p.game_id,p.revision,p.half,count(*) FILTER(WHERE p.counts_as_plate_appearance)::integer AS pa,count(*) FILTER(WHERE p.result='home_run' AND p.counts_as_plate_appearance)::integer AS hr
    FROM ${"appearances"} p JOIN games g USING(game_id,revision) WHERE p.completed GROUP BY p.game_id,p.revision,p.half
  ), bounds AS MATERIALIZED (
    SELECT p.game_id,p.revision,p.inning,p.half,min(p.play_sequence) AS first_sequence,max(p.play_sequence) AS last_sequence
    FROM ${"park_plays"} p JOIN games g USING(game_id,revision) WHERE p.applied GROUP BY p.game_id,p.revision,p.inning,p.half
  ), halves AS (
    SELECT s.game_id,s.revision,s.half,s.inning,(g.normal_end AND s.inning<=8 AND s.kind='half_inning_start' AND s.after_outs=0 AND ${"s.base_mask=0"} AND e.after_outs=3 AND e.after_inning=s.inning AND e.after_half=s.half) AS complete,
    CASE WHEN s.half='top' THEN e.after_away_score-s.after_away_score ELSE e.after_home_score-s.after_home_score END AS runs
    FROM bounds b JOIN ${"park_plays"} s ON s.game_id=b.game_id AND s.revision=b.revision AND s.play_sequence=b.first_sequence
    JOIN ${"park_plays"} e ON e.game_id=b.game_id AND e.revision=b.revision AND e.play_sequence=b.last_sequence
    JOIN games g ON g.game_id=b.game_id AND g.revision=b.revision
  ), half_summary AS MATERIALIZED (SELECT game_id,revision,half,count(*) FILTER(WHERE complete)::integer AS complete_halves,COALESCE(sum(runs) FILTER(WHERE complete),0)::integer AS complete_runs,count(*) FILTER(WHERE NOT complete)::integer AS excluded_halves FROM halves GROUP BY game_id,revision,half)
  SELECT g.game_id AS "gameId",g.revision,g.season,to_char(g.game_date,'YYYY-MM-DD') AS "gameDate",g.document_hash AS "documentHash",g.stadium,${'g.venue_id AS "parkId",'}t.team_id AS "teamId",o.team_id AS "opponentId",t.side,g.normal_end AS "normalEnd",COALESCE(p.pa,0) AS pa,COALESCE(p.hr,0) AS "homeRuns",${"t.final_runs"} AS runs,COALESCE(h.complete_halves,0) AS "completeHalves",COALESCE(h.complete_runs,0) AS "completeRuns",COALESCE(h.excluded_halves,0) AS "excludedHalves"
  FROM games g JOIN ${"teams"} t USING(game_id,revision) JOIN ${"teams"} o ON o.game_id=g.game_id AND o.revision=g.revision AND o.side<>t.side
  LEFT JOIN pas p ON p.game_id=g.game_id AND p.revision=g.revision AND p.half=CASE WHEN t.side='away' THEN 'top' ELSE 'bottom' END
  LEFT JOIN half_summary h ON h.game_id=g.game_id AND h.revision=g.revision AND h.half=CASE WHEN t.side='away' THEN 'top' ELSE 'bottom' END
  ORDER BY g.game_id COLLATE "C",t.side COLLATE "C"`,
    analysisScopeParameters(scope),
  );
  return Value.Decode(
    Type.Array(ParkEnvironmentRowSchema),
    result.rows.map((r) => ({
      ...r,
      parkId: r.parkId,
    })),
  );
}

const commonParkGames = `games AS MATERIALIZED (
 SELECT r.* FROM (${currentModelGames}) r WHERE ${ANALYSIS_GAME_WHERE} AND r.game_status='final'
), teams AS MATERIALIZED (${modelFacts("game_team", "side,team_id,final_runs")}),
 appearances AS MATERIALIZED (${modelFacts("plate_appearance", "completed,counts_as_pa AS counts_as_plate_appearance,result,half")}),
 plays AS MATERIALIZED (${modelFacts("play", "play_seq AS play_sequence,kind,applied,inning,half,after_state_id")}),
 states AS MATERIALIZED (${modelFacts("game_state", "state_id,outs,base_mask,inning,half,away_score,home_score")}),
 park_plays AS MATERIALIZED (
 SELECT p.*,s.outs AS after_outs,s.base_mask,s.inning AS after_inning,s.half AS after_half,
 s.away_score AS after_away_score,s.home_score AS after_home_score
 FROM plays p JOIN states s ON s.game_id=p.game_id AND s.revision=p.revision AND s.state_id=p.after_state_id)`;
