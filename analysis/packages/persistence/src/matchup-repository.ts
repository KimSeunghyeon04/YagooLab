import {
  withPitchSnapshot,
  pitchQuery,
  type PitchClient,
  type PitchPool,
  selectedPitchGames,
  commonPitchFacts,
  commonAppearances,
  commonPitchRows,
  commonPaJoin,
} from "./pitch-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  MatchupQuerySchema,
  MatchupOpponentsQuerySchema,
  MatchupOpponentsResponseSchema,
  DirectMatchupResponseSchema,
  MatchupResponseSchema,
  MatchupConditionCountsSchema,
  resolveAnalysisSampleScope,
  canonicalStringify,
  type AnalysisScope,
  type MatchupQuery,
  type MatchupOpponentsQuery,
  type MatchupResponse,
} from "@bw/contracts";
import { analyzeMatchup, matchupConditionKey, summarizeDirectMatchup } from "@bw/game-core";
import { analysisGameSelection } from "./analysis-scope.js";
import {
  readAnalysisPlayerIds,
  readPitchOutcomeCohort,
  type PitchOutcomeCohort,
} from "./pitch-outcomes.js";
import { pitchEligibilitySql } from "./analysis-pitch-input.js";
interface MatchupCohortCache {
  hasPrefix(prefix: string): boolean;
  get(key: string): Promise<PitchOutcomeCohort> | undefined;
  load(key: string, read: () => Promise<PitchOutcomeCohort>): Promise<PitchOutcomeCohort>;
}
const opponentSchema = MatchupOpponentsResponseSchema.properties.players.items;
const rosterSchema = Type.Array(Type.Pick(opponentSchema, ["id", "name", "teams"]));
const countsSchema = Type.Array(Type.Pick(opponentSchema, ["id", "pitches", "plateAppearances"]));
type Roster = typeof rosterSchema.static;
interface SeasonRosterCache {
  load(key: string, read: () => Promise<Roster>): Promise<Roster>;
}

async function readSeasonRoster(client: PitchClient, scope: AnalysisScope): Promise<Roster> {
  const selection = analysisGameSelection(scope);

  const { rows } = await pitchQuery(
    client,
    `SELECT s.player_id AS id,coalesce(min(s.player_name COLLATE "C"),s.player_id) AS name,
      array_agg(DISTINCT t.team_name COLLATE "C" ORDER BY t.team_name COLLATE "C") AS teams
    FROM ${"stat_games"} r
    JOIN ${"stat_roster"} s USING (game_id,revision)
    JOIN ${"stat_teams"} t ON (t.game_id,t.revision,t.side)=(s.game_id,s.revision,s.side)
    WHERE ${scope.sample === undefined ? "r.season=$1 AND r.competition<>'allstar'" : selection.where}
    GROUP BY s.player_id`,
    scope.sample === undefined ? [scope.season] : selection.parameters,
  );
  return Value.Decode(rosterSchema, rows);
}

async function matchupSourceIds(
  client: PitchClient,
  scope: AnalysisScope,
  batterId: string,
  pitcherId: string,
): Promise<MatchupResponse["sourceIds"]> {
  if (scope.sample === undefined) return undefined;
  const batter = await readAnalysisPlayerIds(client, batterId);
  const pitcher = await readAnalysisPlayerIds(client, pitcherId);
  return { batter: batter ?? [batterId], pitcher: pitcher ?? [pitcherId] };
}

async function seasonRosterKey(client: PitchClient, season: number): Promise<string> {
  return `${season}:${client.snapshot.hash}`;
}

export class MatchupRepository {
  public constructor(
    private readonly pool: PitchPool,
    private readonly directCohorts?: MatchupCohortCache,
    private readonly seasonRosters?: SeasonRosterCache,
  ) {}
  public async opponents(input: MatchupOpponentsQuery) {
    const query = Value.Decode(MatchupOpponentsQuerySchema, input);
    const { role, playerId, ...scopeQuery } = query;
    const scope = resolveAnalysisSampleScope(scopeQuery);
    const selection = analysisGameSelection(scope);
    const actor = role === "pitcher" ? "pitcher_id" : "batter_id";
    const opponent = role === "pitcher" ? "batter_id" : "pitcher_id";
    const { observations, roster } = await withPitchSnapshot(this.pool, async (client) => {
      const actorIds =
        scope.sample === undefined ? undefined : await readAnalysisPlayerIds(client, playerId);
      const { rows } = await pitchQuery(
        client,
        `WITH selected_games AS MATERIALIZED (
          ${selectedPitchGames(scope)}
        ), ${commonPitchFacts + "," + commonAppearances + ","} observations AS (
          SELECT p.${opponent} AS id, count(*) AS pitches, 0 AS pa
          FROM ${"pitch_facts p"}
          WHERE p.actual AND p.${actor}=ANY($5::text[]) AND p.${opponent} IS NOT NULL
          GROUP BY p.${opponent}
          UNION ALL
          SELECT f.${opponent} AS id, 0 AS pitches, count(*) AS pa
          FROM ${"pa_facts f"}
          WHERE f.completed AND f.counts_as_plate_appearance
            AND f.${actor}=ANY($5::text[]) AND f.${opponent} IS NOT NULL
          GROUP BY f.${opponent}
        )
        SELECT id,sum(pitches)::integer AS pitches,sum(pa)::integer AS "plateAppearances"
        FROM observations GROUP BY id`,
        [...selection.parameters, actorIds ?? [playerId]],
      );
      const observations = Value.Decode(countsSchema, rows);
      const roster =
        this.seasonRosters === undefined || scope.sample !== undefined
          ? await readSeasonRoster(client, scope)
          : await this.seasonRosters.load(await seasonRosterKey(client, scope.season), () =>
              readSeasonRoster(client, scope),
            );
      return { observations, roster };
    });
    const players = new Map<string, typeof opponentSchema.static>(
      roster.map(
        ({ id, name, teams }) =>
          [id, { id, name, teams: [...teams], pitches: 0, plateAppearances: 0 }] as const,
      ),
    );
    for (const { id, pitches, plateAppearances } of observations) {
      const identity = players.get(id) ?? { id, name: id, teams: [] };
      players.set(id, { ...identity, pitches, plateAppearances });
    }
    const ordered = [...players.values()].map((value) => ({ value, order: Buffer.from(value.id) }));
    ordered.sort(
      (a, b) =>
        b.value.plateAppearances - a.value.plateAppearances ||
        b.value.pitches - a.value.pitches ||
        Buffer.compare(a.order, b.order),
    );
    return Value.Decode(MatchupOpponentsResponseSchema, {
      query,
      scope,
      players: ordered.map(({ value }) => value),
    });
  }
  public async direct(input: MatchupQuery) {
    const query = Value.Decode(MatchupQuerySchema, input);
    const { pitcherId, batterId, ...scopeQuery } = query;
    const scope = resolveAnalysisSampleScope(scopeQuery);
    const {
      cohort: { rows, appearances },
      sourceIds,
    } = await withPitchSnapshot(this.pool, async (client, release) => {
      const sourceIds = await matchupSourceIds(client, scope, batterId, pitcherId);
      const read = async () => {
        const cohort = await readPitchOutcomeCohort(
          client,
          scope,
          batterId,
          "batter",
          pitcherId,
          undefined,
          sourceIds?.batter,
          sourceIds?.pitcher,
        );
        await release();
        return cohort;
      };
      const cache = this.directCohorts;
      if (cache === undefined || sourceIds !== undefined)
        return { cohort: await read(), sourceIds };
      const key = await readDirectKey(client, scope, batterId, pitcherId);
      const cached = cache.get(key);
      if (cached !== undefined) await release();
      return { cohort: await (cached ?? cache.load(key, read)), sourceIds };
    });
    return Value.Decode(
      DirectMatchupResponseSchema,
      summarizeDirectMatchup(
        query,
        scope,
        rows,
        appearances.map(({ row }) => row),
        sourceIds,
      ),
    );
  }
  public async analyze(input: MatchupQuery) {
    const query = Value.Decode(MatchupQuerySchema, input),
      { pitcherId, batterId, ...scopeQuery } = query,
      scope = resolveAnalysisSampleScope(scopeQuery);
    return withPitchSnapshot(this.pool, async (client, release) => {
      const sourceIds = await matchupSourceIds(client, scope, batterId, pitcherId);
      const prefix = directCohortPrefix(scope, batterId, pitcherId);
      const { sources, manifest } = await client.readSource(scope);
      const cacheKey =
        sourceIds === undefined && this.directCohorts?.hasPrefix(prefix) === true
          ? await readDirectKey(client, scope, batterId, pitcherId, manifest)
          : undefined;
      const covered = cacheKey === undefined ? undefined : await this.directCohorts?.get(cacheKey);
      const overlap =
        covered !== undefined && (covered.rows.length > 0 || covered.appearances.length > 0)
          ? covered
          : undefined;
      const { rows, appearances } = await readPitchOutcomeCohort(
        client,
        scope,
        batterId,
        "batter",
        overlap === undefined ? undefined : pitcherId,
        overlap,
        sourceIds?.batter,
      );
      const plateAppearances = appearances.map(({ row }) => row);
      const decoded = await readConditions(
        client,
        scope,
        sourceIds?.pitcher ?? [pitcherId],
        sourceIds?.batter ?? [batterId],
        sources.map((g) => g.gameId),
      );
      await release();
      decoded.sort((a, b) => {
        const left = canonicalStringify(a),
          right = canonicalStringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
      const target = decoded
          .filter((g) => g.kind === "pitcher")
          .map(({ kind, ...g }) => {
            void kind;
            return g;
          }),
        league = decoded
          .filter((g) => g.kind === "league")
          .map(({ kind, ...g }) => {
            void kind;
            return g;
          });
      const sourceHash = createHash("sha256")
        .update(
          canonicalStringify({
            version: 1,
            manifest,
            rows,
            plateAppearances,
            target,
            league,
          }),
        )
        .digest("hex");
      return Value.Decode(
        MatchupResponseSchema,
        analyzeMatchup(query, scope, sourceHash, rows, plateAppearances, target, league, sourceIds),
      );
    });
  }
}

function directCohortPrefix(scope: AnalysisScope, batterId: string, pitcherId: string): string {
  // PostgreSQL matches IDs as stored, including distinct Unicode normalization forms.
  return (
    JSON.stringify([
      scope.season,
      scope.competition,
      scope.dateFrom,
      scope.dateTo,
      batterId,
      pitcherId,
    ]) + ":"
  );
}

async function readDirectKey(
  client: PitchClient,
  scope: AnalysisScope,
  batterId: string,
  pitcherId: string,
  knownManifest?: string,
) {
  const { manifest, supplements } = {
    manifest: knownManifest ?? (await client.sourceHash(scope)),
    supplements: client.snapshot.hash,
  };
  return directCohortPrefix(scope, batterId, pitcherId) + JSON.stringify([manifest, supplements]);
}

const conditionRows = Type.Array(
  Type.Object(
    {
      ...MatchupConditionCountsSchema.properties,
      kind: Type.Union([Type.Literal("pitcher"), Type.Literal("league")]),
    },
    { additionalProperties: false },
  ),
);
type ConditionRow = (typeof conditionRows.static)[number];

// League cells must include games from the entire scope, even batches in which
// the selected pitcher never appeared. Intersect the keys only after summing.
async function readConditions(
  client: PitchClient,
  scope: AnalysisScope,
  pitcherIds: readonly string[],
  batterIds: readonly string[],
  games: readonly string[],
) {
  const selection = analysisGameSelection(scope);
  const dimensions = '"pitchType",balls,strikes,stance,"speedBand"';
  const counts = `count(*)::integer AS pitches,count(*) FILTER(WHERE swing)::integer AS swings,
    count(*) FILTER(WHERE whiff)::integer AS whiffs,count(*) FILTER(WHERE called_strike)::integer AS "calledStrikes"`;
  const sql = `WITH ${matchupConditions(client, scope)}
    SELECT 'pitcher' AS kind,${dimensions},${counts}
    FROM eligible WHERE pitcher_id=ANY($5::text[]) GROUP BY ${dimensions}
    UNION ALL
    SELECT 'league' AS kind,${dimensions},${counts}
    FROM eligible WHERE batter_id<>ALL($6::text[]) GROUP BY ${dimensions}`;
  const grouped = {
    pitcher: new Map<string, ConditionRow>(),
    league: new Map<string, ConditionRow>(),
  };
  // Bound game state and tracking materialization within the same read transaction.
  const size = 160;
  for (let offset = 0; offset < games.length; offset += size) {
    const params = [...selection.parameters, pitcherIds, batterIds];
    const { rows } = await pitchQuery(client, sql, [...params, games.slice(offset, offset + size)]);
    for (const row of Value.Decode(conditionRows, rows)) {
      const key = matchupConditionKey(row);
      const group = grouped[row.kind],
        previous = group.get(key);
      if (!previous) group.set(key, row);
      else {
        previous.pitches += row.pitches;
        previous.swings += row.swings;
        previous.whiffs += row.whiffs;
        previous.calledStrikes += row.calledStrikes;
      }
    }
  }
  const result = [...grouped.pitcher.values()];
  for (const [key, row] of grouped.league) if (grouped.pitcher.has(key)) result.push(row);
  return result;
}

function matchupConditions(client: PitchClient, scope: AnalysisScope) {
  const stance = "p.effective_stance";
  const select = `p.pitch_type AS "pitchType",p.before_balls AS balls,p.before_strikes AS strikes,
    ${stance} AS stance,floor(p.speed_kph/5)::integer AS "speedBand",
    p.pitcher_id,p.batter_id,p.swing,p.whiff,p.called_strike`;
  const measured = "p.pitch_type IS NOT NULL AND p.speed_kph>0 AND p.speed_kph<500";
  const eligible = `${stance} IS NOT NULL AND ${pitchEligibilitySql}`;
  const batch = "r.game_id=ANY($7::text[])";
  return `selected_games AS MATERIALIZED (${selectedPitchGames(scope, batch)}),
    ${commonPitchFacts},${commonAppearances},${commonPitchRows("p.actual AND " + measured, { profile: true })},
    eligible AS MATERIALIZED (SELECT ${select} FROM pitch_rows p ${commonPaJoin} WHERE ${eligible})`;
}
