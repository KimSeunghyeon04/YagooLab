import {
  withPitchSnapshot,
  pitchQuery,
  pitchManifest,
  type PitchClient,
  type PitchPool,
} from "./pitch-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  AnalysisScopeQuerySchema,
  BaserunningTotalsSchema,
  BaserunningResponseSchema,
  resolveAnalysisScope,
  canonicalStringify,
  type AnalysisScope,
  type AnalysisScopeQuery,
  type BaserunningResponse,
  type BaserunningTotals,
} from "@bw/contracts";
import { baserunningOpportunities, summarizeBaserunningOpportunities } from "@bw/game-core";
import { analysisScopeParameters, ANALYSIS_GAME_WHERE } from "./analysis-scope.js";
import { readAnalysisPlays } from "./analysis-plays.js";

function scopedBaserunnerFacts(client: PitchClient) {
  return `WITH scoped_facts AS (
    SELECT r.game_id, f.*, i.identity_key AS player_identity_key
    FROM stat_games r JOIN analysis_v1.running_line f
      ON f.dataset_id=r.dataset_id AND f.unit_id=r.game_id AND f.revision=r.revision
    JOIN stat_players i ON i.source_id=f.player_id
    WHERE ${ANALYSIS_GAME_WHERE}
  )`;
}
const baserunningTotals = `count(DISTINCT f.game_id)::integer AS games,
  sum(f.advances)::integer AS advances,sum(f.extra_bases_taken)::integer AS "extraBases",
  sum(f.runs)::integer AS runs,sum(f.stolen_bases)::integer AS "stolenBases",
  sum(f.caught_stealing)::integer AS "caughtStealing",sum(f.pickoffs)::integer AS pickoffs`;

type Summary = Pick<BaserunningResponse, "players" | "teams" | "sourceHash">;
interface SummaryCache {
  load(key: string, read: () => Promise<Summary>): Promise<Summary>;
}

async function readSummary(
  client: PitchClient,
  scope: AnalysisScope,
  manifest: string,
): Promise<Summary> {
  const { rows } = await pitchQuery(
    client,
    `${scopedBaserunnerFacts(client)}, team_facts AS MATERIALIZED (
      SELECT f.*,t.team_id,t.team_name,t.team_identity_key FROM scoped_facts f JOIN ${"stat_teams"} t USING(game_id,revision,side)
    ), totals AS (
      SELECT 0 AS kind,f.player_identity_key AS identity,f.player_id AS "playerId",
        COALESCE(min(s.name COLLATE "C"),f.player_id) AS name,f.team_id AS "teamId",
        min(f.team_name) AS "teamName",${baserunningTotals}
      FROM team_facts f
      ${`LEFT JOIN (SELECT game_id,revision,side,player_id,player_name AS name FROM stat_roster) s USING(game_id,revision,side,player_id)`}
      GROUP BY f.player_identity_key,f.player_id,f.team_id
      UNION ALL
      SELECT 1 AS kind,f.team_identity_key AS identity,NULL AS "playerId",min(f.team_name) AS name,
        f.team_id AS "teamId",min(f.team_name) AS "teamName",${baserunningTotals}
      FROM team_facts f GROUP BY f.team_identity_key,f.team_id
    ) SELECT * FROM totals
      ORDER BY kind,(CASE WHEN kind=0 THEN identity END) COLLATE "C","teamId" COLLATE "C"`,
    analysisScopeParameters(scope),
  );
  const players: BaserunningResponse["players"] = [],
    teams: BaserunningResponse["teams"] = [];
  const rate = (r: BaserunningTotals) => ({
    ...r,
    stealRate:
      r.stolenBases + r.caughtStealing === 0
        ? null
        : r.stolenBases / (r.stolenBases + r.caughtStealing),
  });
  for (const { kind, ...row } of rows) {
    const entry = rate(Value.Decode(BaserunningTotalsSchema, row));
    if (kind === 0) players.push(entry);
    else if (kind === 1) teams.push(entry);
    else throw new Error("Invalid baserunning summary group");
  }
  const sourceHash = createHash("sha256")
    .update(canonicalStringify({ manifest, players, teams }))
    .digest("hex");
  return { players, teams, sourceHash };
}

export class BaserunningAnalysisRepository {
  public constructor(
    private readonly pool: PitchPool,
    private readonly summaries?: SummaryCache,
  ) {}
  public async read(input: AnalysisScopeQuery, playerId: string | null = null) {
    const query = Value.Decode(AnalysisScopeQuerySchema, input),
      scope = resolveAnalysisScope(query, "regular");
    return withPitchSnapshot(this.pool, async (client, release) => {
      const manifest = await pitchManifest(client, scope);
      const cacheKey = JSON.stringify([client.snapshot.hash, manifest]);
      const summary = await (this.summaries?.load(cacheKey, () =>
        readSummary(client, scope, manifest),
      ) ?? readSummary(client, scope, manifest));
      const gameIds =
        playerId === null
          ? []
          : Value.Decode(
              Type.Array(Type.Object({ id: Type.String() }, { additionalProperties: false })),
              (
                await pitchQuery(
                  client,
                  `${scopedBaserunnerFacts(client)}
                   SELECT f.game_id AS id FROM scoped_facts f WHERE f.player_id=$5
                   GROUP BY f.game_id ORDER BY f.game_id COLLATE "C"`,
                  [...analysisScopeParameters(scope), playerId],
                )
              ).rows,
            ).map((r) => r.id);
      const plays = await readAnalysisPlays(client, gameIds);
      await release();
      const opportunities = playerId === null ? [] : baserunningOpportunities(plays, playerId);
      return Value.Decode(BaserunningResponseSchema, {
        query,
        scope,
        playerId,
        ...structuredClone(summary),
        opportunities,
        opportunitySummary: summarizeBaserunningOpportunities(opportunities),
      });
    });
  }
}
