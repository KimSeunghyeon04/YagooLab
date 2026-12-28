import { PublishedLinesSchema } from "@bw/contracts";
import {
  withStatisticsSnapshot,
  type StatisticsReader,
  type StatisticsSource,
} from "./statistics-source.js";
import { createHash } from "node:crypto";
import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  canonicalStringify,
  defaultAnalysisCompetition,
  InvalidAnalysisScopeError,
  resolveAnalysisScope,
  resolveAnalysisSampleScope,
  BattingStatisticsQuerySchema,
  PitchingStatisticsQuerySchema,
  BattingStatisticsTotalsSchema,
  PitchingStatisticsTotalsSchema,
  BattingStatisticsResponseSchema,
  PitchingStatisticsResponseSchema,
  PlayerSeasonBattingTotalsSchema,
  PlayerSeasonPitchingTotalsSchema,
  PlayerCareerBattingTotalsSchema,
  PlayerCareerPitchingTotalsSchema,
  PlayerSeasonStatisticsQuerySchema,
  PlayerGameRecordsQuerySchema,
  PlayerGameBattingRowSchema,
  PlayerGamePitchingRowSchema,
  PlateResultSchema,
  PlayerSplitQuerySchema,
  LeagueBattingTotalsSchema,
  LeaguePitchingTotalsSchema,
  playerSplitBuckets,
  type AnalysisScope,
  type AnalysisScopeQuery,
  type BattingStatisticsQuery,
  type PitchingStatisticsQuery,
  type BattingStatisticsResponse,
  type PitchingStatisticsResponse,
  type PlayerSeasonStatisticsQuery,
  type PlayerSeasonStatisticsResponse,
  type PlayerGameRecordsQuery,
  type PlayerGameRecordsResponse,
  type PlayerSplitQuery,
  type PlayerSplitResponse,
  type PlayerLeagueResponse,
  type PlayerSplitBucket,
} from "@bw/contracts";
import {
  battingStatistics,
  battingValueOpportunities,
  careerRelativeValue,
  leagueBattingValueReference,
  pitchingFip,
  pitchingStatistics,
  rankBatting,
  rankPitching,
  statisticsIdentityKey,
  relativeBattingValue,
  relativePitchingValue,
  summarizeBattingResults,
  summarizePlayerSplits,
  type BattingValueReference,
} from "@bw/game-core";
import { readFipReferences } from "./pitching-fip-reference.js";
import {
  ANALYSIS_GAME_WHERE,
  OPTIONAL_SEASON_ANALYSIS_GAME_WHERE,
  analysisScopeParameters,
  analysisGameSelection,
} from "./analysis-scope.js";

// Team affiliation is the game snapshot. Player rows deliberately remain separated by that team.
const identity = `CASE WHEN $5='player' THEN f.player_identity_key ELSE t.team_identity_key END AS identity,
  CASE WHEN $5='player' THEN f.player_id ELSE NULL END AS "playerId",
  CASE WHEN $5='player' THEN COALESCE(roster.name,f.player_id) ELSE t.team_name END AS name,
  t.team_id AS "teamId",t.team_name AS "teamName"`;
const gameTeamJoin = `JOIN stat_teams t
  ON t.game_id=f.game_id AND t.revision=f.revision AND t.side=f.side`;
const rankingJoins = `${gameTeamJoin}
  LEFT JOIN LATERAL(SELECT min(player_name COLLATE "C") AS name FROM stat_roster s
    WHERE s.game_id=f.game_id AND s.revision=f.revision AND s.side=f.side AND s.player_id=f.player_id) roster ON TRUE`;
function selectedStatPlayer(bySource: boolean, actor: "player" | "batter" | "pitcher" = "player") {
  return bySource
    ? `f.${actor}_id=$5`
    : `f.${actor}_identity_key IN (SELECT identity_key FROM stat_players WHERE player_id=$5)`;
}

const gameFactPlayers = {
  all: "",
  canonical: ` AND ${selectedStatPlayer(false)}`,
  source: ` AND ${selectedStatPlayer(true)}`,
  optionalRankingSource: " AND ($6::text IS NULL OR f.player_id=$6)",
};

function playerGameFactsFrom(
  kind: "batting" | "pitching",
  player: keyof typeof gameFactPlayers,
  joins = "",
  where = ANALYSIS_GAME_WHERE,
) {
  return `FROM stat_${kind} f
    JOIN stat_games r USING(game_id,revision)
    ${joins}
    WHERE ${where}${gameFactPlayers[player]}`;
}

const battingValueTotalsSql = `sum(at_bats)::integer AS "atBats",
    sum(hits)::integer AS hits,sum(doubles)::integer AS doubles,sum(triples)::integer AS triples,
    sum(home_runs)::integer AS "homeRuns",sum(walks)::integer AS walks,
    sum(intentional_walks)::integer AS "intentionalWalks",sum(hit_by_pitch)::integer AS "hitByPitch",
    sum(sacrifice_flies)::integer AS "sacrificeFlies"`;
const battingTotalsSql = `count(DISTINCT game_id)::integer AS games,
    sum(plate_appearances)::integer AS "plateAppearances",${battingValueTotalsSql},
    sum(strikeouts)::integer AS strikeouts,
    sum(sacrifice_bunts)::integer AS "sacrificeBunts",sum(runs)::integer AS runs`;

const opposingBattingTotals = Type.Pick(LeagueBattingTotalsSchema, [
  "atBats",
  "hits",
  "doubles",
  "triples",
  "homeRuns",
  "walks",
  "intentionalWalks",
  "hitByPitch",
  "sacrificeFlies",
]);
const opposingBattingTotalsSql = `
  count(*) FILTER (WHERE f.counts_as_at_bat)::integer AS "atBats",
  count(*) FILTER (WHERE f.result IN ('single','double','triple','home_run'))::integer AS hits,
  count(*) FILTER (WHERE f.result='double')::integer AS doubles,
  count(*) FILTER (WHERE f.result='triple')::integer AS triples,
  count(*) FILTER (WHERE f.result='home_run')::integer AS "homeRuns",
  count(*) FILTER (WHERE f.result IN ('walk','intentional_walk'))::integer AS walks,
  count(*) FILTER (WHERE f.result='intentional_walk')::integer AS "intentionalWalks",
  count(*) FILTER (WHERE f.result='hit_by_pitch')::integer AS "hitByPitch",
  count(*) FILTER (WHERE f.result='sacrifice_fly')::integer AS "sacrificeFlies"`;
const opposingBattingFactsSql = `FROM stat_pa f
  JOIN stat_games r USING(game_id,revision)`;
const officialPitchingAppearance =
  "f.completed AND f.counts_as_batter_faced AND f.pitcher_id IS NOT NULL";
const leagueBattingValueRows = Type.Array(
  Type.Object(
    {
      season: Type.Integer(),
      role: Type.Union([Type.Literal("batting"), Type.Literal("pitching")]),
      player: Type.Union([Type.String(), Type.Null()]),
      ...opposingBattingTotals.properties,
    },
    { additionalProperties: false },
  ),
);

async function readBattingValueReferences(
  client: StatisticsReader,
  battingSeasons: readonly number[],
  pitchingSeasons: readonly number[],
  includeOpposingTotals = false,
) {
  const seasons = [...new Set([...battingSeasons, ...pitchingSeasons])].filter(
    (season) => includeOpposingTotals || client.battingWeights(season) !== undefined,
  );
  const batting = new Map<number, BattingValueReference>();
  const pitching = new Map<number, BattingValueReference>();
  const allowed = new Map<string, Map<number, typeof opposingBattingTotals.static>>();
  if (seasons.length === 0) return { batting, pitching, allowed };
  const { rows } = await client.query(
    `WITH games AS MATERIALIZED (
       SELECT season,game_id,revision FROM stat_games
       WHERE competition='regular' AND season=ANY($1::integer[])
     )
     SELECT r.season,'batting' AS role,i.player_id AS player,${battingValueTotalsSql}
     FROM games r JOIN stat_batting f USING(game_id,revision)
     JOIN stat_players i ON i.identity_key=f.player_identity_key
     GROUP BY GROUPING SETS ((r.season,i.player_id),(r.season))
     HAVING i.player_id IS NULL OR r.season=ANY($2::integer[])
     UNION ALL
     SELECT r.season,'pitching',i.player_id,${opposingBattingTotalsSql}
     FROM games r JOIN stat_pa f USING(game_id,revision)
     JOIN stat_players i ON i.identity_key=f.pitcher_identity_key
     WHERE r.season=ANY($3::integer[]) AND ${officialPitchingAppearance}
     GROUP BY r.season,i.player_id
     ORDER BY season,role,player`,
    [seasons, battingSeasons, pitchingSeasons],
  );
  const samples = Value.Decode(leagueBattingValueRows, rows);
  for (const season of seasons) {
    const weights = client.battingWeights(season);
    const league = samples.find((row) => row.season === season && row.player === null);
    const minimum = client.minimum(season);
    if (weights === undefined || league === undefined || minimum === undefined) continue;
    for (const [role, references] of [
      ["batting", batting],
      ["pitching", pitching],
    ] as const) {
      const players = samples.filter(
        (row) => row.season === season && row.role === role && row.player !== null,
      );
      const reference = leagueBattingValueReference(league, players, weights, minimum);
      if (reference !== undefined) references.set(season, reference);
    }
  }
  if (includeOpposingTotals) {
    for (const row of samples) {
      if (row.role !== "pitching" || row.player === null) continue;
      const years =
        allowed.get(row.player) ?? new Map<number, typeof opposingBattingTotals.static>();
      years.set(row.season, row);
      allowed.set(row.player, years);
    }
  }
  return { batting, pitching, allowed };
}

const seasonOpposingBattingRows = Type.Array(
  Type.Object(
    { season: Type.Integer(), ...opposingBattingTotals.properties },
    { additionalProperties: false },
  ),
);
const rankingOpposingBattingRows = Type.Array(
  Type.Object(
    { identity: Type.String(), teamId: Type.String(), ...opposingBattingTotals.properties },
    { additionalProperties: false },
  ),
);
const rankingOpposingBattingSql = `WITH totals AS (
  SELECT CASE WHEN $5='player' THEN f.pitcher_identity_key ELSE t.team_identity_key END AS identity,
    t.team_id AS "teamId",${opposingBattingTotalsSql}
  ${opposingBattingFactsSql}
  JOIN stat_teams t ON t.game_id=f.game_id AND t.revision=f.revision
    AND t.side=CASE WHEN f.half='top' THEN 'home' ELSE 'away' END
  WHERE ${ANALYSIS_GAME_WHERE} AND ${officialPitchingAppearance}
    AND ($6::text IS NULL OR f.pitcher_id=$6)
  GROUP BY 1,t.team_id
) SELECT * FROM totals ORDER BY identity COLLATE "C","teamId" COLLATE "C"`;

async function readSeasonOpposingBatting(
  client: StatisticsReader,
  parameters: readonly (string | number | null)[],
  bySource: boolean,
  seasons: readonly number[],
) {
  if (seasons.length === 0) return new Map<number, typeof opposingBattingTotals.static>();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT r.season,${opposingBattingTotalsSql}
     ${opposingBattingFactsSql}
     WHERE ${OPTIONAL_SEASON_ANALYSIS_GAME_WHERE} AND ${officialPitchingAppearance}
       AND ${selectedStatPlayer(bySource, "pitcher")} AND r.season=ANY($6::integer[])
     GROUP BY r.season`,
    [...parameters, seasons],
  );
  return new Map(Value.Decode(seasonOpposingBattingRows, rows).map((row) => [row.season, row]));
}

const pitchingGameTotalsSql = `sum(batters_faced) AS bf,sum(outs_recorded) AS outs,sum(hits) AS hits,sum(runs) AS runs,
    sum(walks) AS walks,sum(intentional_walks) AS ibb,sum(hit_by_pitch) AS hbp,sum(strikeouts) AS so,
    CASE WHEN count(pitches)=count(*) THEN sum(pitches) END AS pitches,CASE WHEN count(strikes)=count(*) THEN sum(strikes) END AS strikes,
    CASE WHEN bool_and(official_earned_runs IS NOT NULL) THEN sum(official_earned_runs) ELSE NULL END AS er`;
const pitchingTotalsSql = `count(*)::integer AS games,sum(bf)::integer AS "battersFaced",sum(outs)::integer AS "outsRecorded",
    sum(hits)::integer AS hits,sum(runs)::integer AS runs,sum(walks)::integer AS walks,sum(ibb)::integer AS "intentionalWalks",
    sum(hbp)::integer AS "hitByPitch",sum(so)::integer AS strikeouts,CASE WHEN count(pitches)=count(*) THEN sum(pitches) END::integer AS pitches,CASE WHEN count(strikes)=count(*) THEN sum(strikes) END::integer AS strikes,
    count(er)::integer AS "knownErGames",COALESCE(sum(outs) FILTER(WHERE er IS NOT NULL),0)::integer AS "knownErOuts",
    COALESCE(sum(er),0)::integer AS "knownEarnedRuns"`;
const battingSql = `WITH selected AS (SELECT ${identity},f.*
  ${playerGameFactsFrom("batting", "optionalRankingSource", rankingJoins)})
  SELECT identity,"playerId",min(name COLLATE "C") AS name,"teamId",min("teamName" COLLATE "C") AS "teamName",
    ${battingTotalsSql}
  FROM selected GROUP BY identity,"playerId","teamId" ORDER BY identity COLLATE "C","teamId" COLLATE "C"`;
const pitchingSql = `WITH selected AS (SELECT ${identity},f.*
  ${playerGameFactsFrom("pitching", "optionalRankingSource", rankingJoins)}), per_game AS (
  SELECT identity,"playerId","teamId",game_id,min(name COLLATE "C") AS name,min("teamName" COLLATE "C") AS "teamName",
    ${pitchingGameTotalsSql}
  FROM selected GROUP BY identity,"playerId","teamId",game_id)
  SELECT identity,"playerId",min(name COLLATE "C") AS name,"teamId",min("teamName" COLLATE "C") AS "teamName",
    ${pitchingTotalsSql}
  FROM per_game GROUP BY identity,"playerId","teamId" ORDER BY identity COLLATE "C","teamId" COLLATE "C"`;

function playerSeasonSql(kind: "batting" | "pitching", selection: "all" | "canonical" | "source") {
  const totals =
    kind === "batting"
      ? `SELECT subject,season,${battingTotalsSql} FROM selected GROUP BY subject, GROUPING SETS ((season), ())`
      : `SELECT subject,season,${pitchingTotalsSql} FROM (
           SELECT subject,season,${pitchingGameTotalsSql} FROM selected GROUP BY subject,season,game_id
         ) per_game GROUP BY subject, GROUPING SETS ((season), ())`;
  const all = selection === "all";
  const joins = all
    ? `${gameTeamJoin}
    JOIN stat_players i ON i.identity_key=f.player_identity_key`
    : gameTeamJoin;
  return `WITH selected AS (
    SELECT ${all ? "i.player_id" : "$5::text"} AS subject,f.*,r.season,r.game_date,t.team_id,t.team_name
    ${playerGameFactsFrom(kind, selection, joins, OPTIONAL_SEASON_ANALYSIS_GAME_WHERE)}
  ), clubs AS (
    SELECT subject,season,team_id,min(team_name COLLATE "C") AS name,min(game_date) AS first_date
    FROM selected GROUP BY subject,season,team_id
  ), season_clubs AS (
    SELECT subject,season,array_agg(name ORDER BY first_date,team_id COLLATE "C") AS teams
    FROM clubs GROUP BY subject,season
  ), totals AS (${totals})
  SELECT totals.*,season_clubs.teams FROM totals LEFT JOIN season_clubs USING(subject,season)
  WHERE totals.games > 0 AND (season IS NOT NULL OR $1::integer IS NULL)
  ORDER BY subject COLLATE "C",season DESC NULLS LAST`;
}

async function readSeasonRows(
  client: StatisticsReader,
  kind: "batting" | "pitching",
  selection: "all" | "source" | "canonical",
  parameters: readonly (string | number | null)[],
) {
  const { rows } = await client.query<Record<string, unknown>>(playerSeasonSql(kind, selection), [
    ...parameters,
  ]);
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const { subject, ...row } of rows) {
    const id = Value.Decode(Type.String(), subject);
    const existing = groups.get(id);
    if (existing) existing.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

function playerSeasonTotals<Season extends TSchema, Career extends TSchema>(
  rows: Record<string, unknown>[],
  seasonSchema: Season,
  careerSchema: Career,
) {
  const seasons: Static<Season>[] = [];
  let career: Static<Career> | undefined;
  for (const row of rows) {
    if (row.season === null) {
      const { season, teams, ...totals } = row;
      void season;
      void teams;
      career = Value.Decode(careerSchema, totals);
    } else {
      seasons.push(Value.Decode(seasonSchema, row));
    }
  }
  return { seasons, career };
}

function playerGamesSql(role: PlayerGameRecordsQuery["role"], bySource: boolean, where: string) {
  const kind = role === "batter" ? "batting" : "pitching";
  const batting = `sum(plate_appearances)::integer AS "plateAppearances",sum(at_bats)::integer AS "atBats",
    sum(home_runs)::integer AS "homeRuns"`;
  const pitching = `sum(batters_faced)::integer AS "battersFaced",sum(outs_recorded)::integer AS "outsRecorded",
    CASE WHEN count(pitches)=count(*) THEN sum(pitches) END::integer AS pitches,
    CASE WHEN bool_and(official_earned_runs IS NOT NULL) THEN sum(official_earned_runs)::integer END AS "earnedRuns"`;
  return `SELECT f.game_id AS "gameId",r.source_revision AS revision,to_char(r.game_date,'YYYY-MM-DD') AS "gameDate",
      array_agg(DISTINCT t.team_name COLLATE "C" ORDER BY t.team_name COLLATE "C") AS teams,
      array_agg(DISTINCT opponent.team_name COLLATE "C" ORDER BY opponent.team_name COLLATE "C") AS opponents,
      CASE WHEN min(f.side)=max(f.side) THEN min(f.side) ELSE 'both' END AS side,
      sum(f.hits)::integer AS hits,sum(f.walks)::integer AS walks,
      sum(f.strikeouts)::integer AS strikeouts,sum(f.runs)::integer AS runs,
      ${role === "batter" ? batting : pitching}
    ${playerGameFactsFrom(
      kind,
      bySource ? "source" : "canonical",
      `${gameTeamJoin}
       JOIN stat_teams opponent
         ON opponent.game_id=f.game_id AND opponent.revision=f.revision AND opponent.side<>f.side`,
      where,
    )}
    GROUP BY f.game_id,r.source_revision,r.game_date
    ORDER BY r.game_date DESC,f.game_id COLLATE "C" DESC`;
}

function leagueTotalsSql(
  role: PlayerGameRecordsQuery["role"],
  bySource: boolean | undefined,
  where: string,
) {
  const kind = role === "batter" ? "batting" : "pitching";
  const subject = bySource === undefined ? "all" : bySource ? "source" : "canonical";
  const selected = `SELECT f.* ${playerGameFactsFrom(kind, subject, "", where)}`;
  return role === "batter"
    ? `SELECT ${battingTotalsSql} FROM (${selected}) selected HAVING count(*)>0`
    : `WITH selected AS (${selected}), per_game AS (
      SELECT ${pitchingGameTotalsSql}
      FROM selected GROUP BY game_id${bySource === undefined ? ",side,player_identity_key" : ""}
    ) SELECT ${pitchingTotalsSql} FROM per_game HAVING count(*)>0`;
}

type LeagueTotals =
  typeof LeagueBattingTotalsSchema.static | typeof LeaguePitchingTotalsSchema.static;

async function readLeagueTotals(
  client: StatisticsReader,
  role: PlayerGameRecordsQuery["role"],
  scope: AnalysisScope,
): Promise<LeagueTotals | null> {
  const selection = analysisGameSelection(scope);
  const { rows } = await client.query<Record<string, unknown>>(
    leagueTotalsSql(role, undefined, selection.where),
    selection.parameters,
  );
  if (rows[0] === undefined) return null;
  return role === "batter"
    ? Value.Decode(LeagueBattingTotalsSchema, rows[0])
    : Value.Decode(LeaguePitchingTotalsSchema, rows[0]);
}

const splitAppearance = Type.Object(
  {
    gameId: Type.String({ minLength: 1 }),
    revision: Type.Integer({ minimum: 1 }),
    pitcherId: Type.String({ minLength: 1 }),
    opponentBattingSide: Type.Union([
      Type.Literal("L"),
      Type.Literal("R"),
      Type.Literal("S"),
      Type.Null(),
    ]),
    side: Type.Union([Type.Literal("home"), Type.Literal("away")]),
    scoringPosition: Type.Union([Type.Boolean(), Type.Null()]),
    result: PlateResultSchema,
    countsAsAtBat: Type.Boolean(),
    balls: Type.Union([Type.Integer({ minimum: 0, maximum: 3 }), Type.Null()]),
    strikes: Type.Union([Type.Integer({ minimum: 0, maximum: 2 }), Type.Null()]),
  },
  { additionalProperties: false },
);

function commonSplitSql({ role, source, split, countFor }: PlayerSplitQuery, where: string) {
  const batter = role === "batter";
  const hand = split === "hand";
  const pitch = countFor !== undefined || (hand && !batter);
  // Keep play and state lookups local to the selected appearances. Materializing the
  // complete historical state views for a single player can exceed the statement limit.
  const join = (
    relation: string,
    alias: string,
    on: string,
  ) => ` LEFT JOIN LATERAL (SELECT * FROM analysis_v1.${relation} ${alias}
 WHERE ${alias}.dataset_id=f.dataset_id AND ${alias}.unit_id=f.unit_id AND ${alias}.revision=f.revision AND ${on} OFFSET 0) ${alias} ON TRUE`;
  return `WITH selected AS MATERIALIZED (
 SELECT f.* FROM stat_pa f JOIN stat_games r USING(game_id,revision)
 WHERE ${where} AND ${selectedStatPlayer(source !== undefined, role)}
 AND f.completed AND f.${batter ? "counts_as_pa" : "counts_as_bf"}
 )
 SELECT f.game_id AS "gameId",f.revision,
 ${hand ? "coalesce(s.pitcher_id,f.pitcher_id)" : "f.pitcher_id"} AS "pitcherId",
 ${!hand ? "NULL" : batter ? "d.throwing_hand" : "coalesce(t.observed_stance,d.registered_stance)"} AS "opponentBattingSide",
 CASE WHEN f.half='${batter ? "top" : "bottom"}' THEN 'away' ELSE 'home' END AS side,
 ${split === "risp" ? "CASE WHEN e.applied THEN (s.base_mask & 6)<>0 END" : "NULL"} AS "scoringPosition",
 f.result,f.counts_as_ab AS "countsAsAtBat",
 ${
   countFor === undefined
     ? "NULL AS balls,NULL AS strikes"
     : `CASE WHEN c.balls BETWEEN 0 AND 3 AND c.strikes BETWEEN 0 AND 2 THEN c.balls END AS balls,
 CASE WHEN c.balls BETWEEN 0 AND 3 AND c.strikes BETWEEN 0 AND 2 THEN c.strikes END AS strikes`
 }
 FROM selected f
 ${hand || split === "risp" ? join("play", "e", "e.play_id=f.end_play_id") + join("game_state", "s", "s.state_id=e.before_state_id") : ""}
 ${
   pitch
     ? `LEFT JOIN LATERAL (
 SELECT p.pitch_id,p.batter_id,p.before_state_id FROM analysis_v1.pitch p
 WHERE p.dataset_id=f.dataset_id AND p.unit_id=f.unit_id AND p.revision=f.revision
 AND p.pa_id=f.pa_id AND p.pitch_call<>'no_pitch'
 ORDER BY p.pitch_seq DESC LIMIT 1) q ON TRUE`
     : ""
 }
 ${countFor !== undefined ? join("game_state", "c", "c.state_id=q.before_state_id") : ""}
 ${hand ? join("player_decision", "d", batter ? "d.player_id=coalesce(s.pitcher_id,f.pitcher_id)" : "d.player_id=coalesce(s.batter_id,f.batter_id)") : ""}
 ${hand && !batter ? join("pitch_tracking", "l", "l.pitch_id=q.pitch_id AND q.batter_id=coalesce(s.batter_id,f.batter_id)") + join("tracking", "t", "t.tracking_id=l.tracking_id") : ""}
 ORDER BY f.game_id COLLATE "C",f.plate_appearance_index`;
}

// A single generation covers the default career view. Recheck classification and
// identity links as well as revisions under the same snapshot as a cache miss.
async function regularRecordFingerprint(client: StatisticsReader) {
  return client.snapshot.hash;
}

async function buildRegularRecords(client: StatisticsReader, signal: AbortSignal) {
  const parameters = [null, "regular", null, null];
  const batting = await readSeasonRows(client, "batting", "all", parameters);
  signal.throwIfAborted();
  const pitching = await readSeasonRows(client, "pitching", "all", parameters);
  signal.throwIfAborted();
  const seasons = (groups: typeof batting) => [
    ...new Set(
      [...groups.values()].flatMap((rows) =>
        rows.flatMap(({ season }) =>
          season === null ? [] : [Value.Decode(Type.Integer(), season)],
        ),
      ),
    ),
  ];
  const pitchingYears = seasons(pitching);
  const battingReferences = await readBattingValueReferences(
    client,
    seasons(batting),
    pitchingYears,
    true,
  );
  signal.throwIfAborted();
  const fipReferences = await readFipReferences(client, pitchingYears);
  signal.throwIfAborted();
  return { batting, pitching, battingReferences, fipReferences };
}

export async function readPublishedLines(
  pool: StatisticsSource,
  season: number,
  offset: number,
  search: string,
  player: string,
) {
  return withStatisticsSnapshot(pool, async (reader) => {
    const rows = await reader.query(
      `WITH lines AS (
 SELECT unit_id,revision,side,player_id,'batting' AS role,at_bats,hits,walks,strikeouts,null::int AS outs,null::int AS pitches
 FROM analysis_v1.batting_line WHERE dataset_id=$4
 UNION ALL
 SELECT unit_id,revision,side,player_id,'pitching',null,hits,walks,strikeouts,outs_recorded,pitches
 FROM analysis_v1.pitching_line WHERE dataset_id=$4)
 SELECT g.game_id AS game,to_char(g.game_date,'YYYY-MM-DD') AS date,g.competition,t.display_name AS team,
 l.player_id AS player,s.player_name AS name,l.role,l.at_bats AS "atBats",l.hits,l.walks,l.strikeouts,l.outs,l.pitches
 FROM stat_games g JOIN lines l ON g.game_id=l.unit_id AND l.revision=g.revision
 JOIN analysis_v1.game_team t ON t.dataset_id=g.dataset_id AND t.unit_id=g.game_id AND t.revision=g.revision AND t.side=l.side
 LEFT JOIN stat_roster s ON s.game_id=g.game_id AND s.revision=g.revision AND s.side=l.side AND s.player_id=l.player_id
 WHERE g.season=$1 AND ($5='' OR l.player_id IN (SELECT source_id FROM stat_players WHERE player_id=$5)) AND ($3='' OR strpos(lower(concat_ws(' ',l.player_id,s.player_name,t.display_name)),lower($3))>0)
 ORDER BY g.game_date DESC,g.game_id COLLATE "C",l.side,l.role,l.player_id COLLATE "C" LIMIT 201 OFFSET $2`,
      [season, offset, search, reader.snapshot.dataset, player],
    );
    return Value.Decode(PublishedLinesSchema, rows.rows);
  });
}
export class PlayerStatisticsRepository {
  private prepared?: {
    fingerprint: string;
    records: Awaited<ReturnType<typeof buildRegularRecords>>;
  };

  public async prepareRegularRecords(signal: AbortSignal) {
    await withStatisticsSnapshot(this.pool, async (client, release) => {
      const fingerprint = await regularRecordFingerprint(client);
      if (this.prepared?.fingerprint === fingerprint) return;
      signal.throwIfAborted();
      const records = await buildRegularRecords(client, signal);
      await release();
      signal.throwIfAborted();
      this.prepared = { fingerprint, records };
    });
  }
  private readonly leagueReferences = new Map<string, Promise<LeagueTotals | null>>();
  public constructor(private readonly pool: StatisticsSource) {}
  public async batting(input: BattingStatisticsQuery): Promise<BattingStatisticsResponse> {
    return (await this.battingWithManifest(input)).response;
  }
  public async pitching(input: PitchingStatisticsQuery): Promise<PitchingStatisticsResponse> {
    return (await this.pitchingWithManifest(input)).response;
  }
  public async playerGames(input: PlayerGameRecordsQuery): Promise<PlayerGameRecordsResponse> {
    const query = Value.Decode(PlayerGameRecordsQuerySchema, input);
    const { player, source, role, ...options } = query;
    const scope = resolveAnalysisSampleScope(options);
    const selection = analysisGameSelection(scope);
    const { rows } = await withStatisticsSnapshot(this.pool, (client) =>
      client.query<Record<string, unknown>>(
        playerGamesSql(role, source !== undefined, selection.where),
        [...selection.parameters, player],
      ),
    );
    return role === "batter"
      ? { query, scope, role, rows: Value.Decode(Type.Array(PlayerGameBattingRowSchema), rows) }
      : { query, scope, role, rows: Value.Decode(Type.Array(PlayerGamePitchingRowSchema), rows) };
  }
  public async playerLeague(input: PlayerGameRecordsQuery): Promise<PlayerLeagueResponse> {
    const query = Value.Decode(PlayerGameRecordsQuerySchema, input);
    const { player, source, role, ...options } = query;
    const scope = resolveAnalysisSampleScope(options);
    const { parameters, where } = analysisGameSelection(scope);
    const { playerTotals, leagueTotals } = await withStatisticsSnapshot(
      this.pool,
      async (client) => {
        const manifest = await client.sourceHash(scope);
        const playerTotals = (
          await client.query<Record<string, unknown>>(
            leagueTotalsSql(role, source !== undefined, where),
            [...parameters, player],
          )
        ).rows[0];
        const key = `${role}:${client.snapshot?.hash ?? ""}:${manifest}`;
        let reference = this.leagueReferences.get(key);
        if (reference === undefined) {
          reference = readLeagueTotals(client, role, scope);
          this.leagueReferences.set(key, reference);
          if (this.leagueReferences.size > 32) {
            const oldest = this.leagueReferences.keys().next().value;
            if (oldest !== undefined) this.leagueReferences.delete(oldest);
          }
        }
        try {
          return { playerTotals, leagueTotals: await reference };
        } catch (error) {
          if (this.leagueReferences.get(key) === reference) this.leagueReferences.delete(key);
          throw error;
        }
      },
    );
    if (role === "batter") {
      return {
        query,
        scope,
        role,
        player: playerTotals
          ? battingStatistics(Value.Decode(LeagueBattingTotalsSchema, playerTotals))
          : null,
        league: leagueTotals
          ? battingStatistics(Value.Decode(LeagueBattingTotalsSchema, leagueTotals))
          : null,
      };
    }
    return {
      query,
      scope,
      role,
      player: playerTotals
        ? pitchingStatistics(Value.Decode(LeaguePitchingTotalsSchema, playerTotals))
        : null,
      league: leagueTotals
        ? pitchingStatistics(Value.Decode(LeaguePitchingTotalsSchema, leagueTotals))
        : null,
    };
  }
  public async playerSplits(input: PlayerSplitQuery): Promise<PlayerSplitResponse> {
    const query = Value.Decode(PlayerSplitQuerySchema, input);
    const { player, role, split, source, countFor, ...options } = query;
    void source;
    const buckets: readonly PlayerSplitBucket[] = playerSplitBuckets[split];
    if (countFor !== undefined && !buckets.includes(countFor))
      throw new InvalidAnalysisScopeError("카운트별로 볼 상황을 현재 비교 기준에서 선택하세요.");
    const scope = resolveAnalysisSampleScope(options);
    const selection = analysisGameSelection(scope);
    const appearances = await withStatisticsSnapshot(this.pool, async (client) => {
      const { rows } = await client.query<Record<string, unknown>>(
        commonSplitSql(query, selection.where),
        [...selection.parameters, player],
      );
      const captured = Value.Decode(Type.Array(splitAppearance), rows);

      return captured.map((row) => {
        const hand = row.opponentBattingSide;
        let bucket: PlayerSplitBucket = "unknown";
        if (split === "venue") bucket = row.side;
        if (split === "hand" && (hand === "L" || hand === "R")) bucket = hand;
        if (split === "risp" && row.scoringPosition !== null)
          bucket = row.scoringPosition ? "risp" : "no-risp";
        return {
          result: row.result,
          countsAsAtBat: row.countsAsAtBat,
          bucket,
          balls: row.balls,
          strikes: row.strikes,
        };
      });
    });
    const rows = summarizePlayerSplits(buckets, appearances);
    if (countFor === undefined) return { query, scope, rows };
    const groups = new Map<number, typeof appearances>();
    for (const appearance of appearances) {
      if (appearance.bucket !== countFor) continue;
      const key =
        appearance.balls === null || appearance.strikes === null
          ? 12
          : appearance.balls * 3 + appearance.strikes;
      const group = groups.get(key);
      if (group) group.push(appearance);
      else groups.set(key, [appearance]);
    }
    const byCount = [...groups]
      .sort(([a], [b]) => a - b)
      .map(([key, group]) => ({
        count: key === 12 ? null : { balls: Math.floor(key / 3), strikes: key % 3 },
        ...summarizeBattingResults(group),
      }));
    return { query, scope, rows, byCount };
  }
  public async playerSeasons(
    input: PlayerSeasonStatisticsQuery,
  ): Promise<PlayerSeasonStatisticsResponse> {
    const query = Value.Decode(PlayerSeasonStatisticsQuerySchema, input);
    const { player, sourceRole, season, ...options } = query;
    if (season === undefined && (options.dateFrom !== undefined || options.dateTo !== undefined))
      throw new InvalidAnalysisScopeError("기간을 지정하려면 시즌을 함께 지정해야 합니다.");
    const scope = season === undefined ? null : resolveAnalysisScope({ season, ...options });
    const competition = options.competition ?? defaultAnalysisCompetition;
    const parameters = [
      scope?.season ?? null,
      competition,
      scope?.dateFrom ?? null,
      scope?.dateTo ?? null,
      player,
    ];
    const bySource = sourceRole !== undefined;
    const {
      batting,
      pitching,
      careerBatting,
      careerPitching,
      battingReferences,
      pitchingAllowed,
      fipReferences,
    } = await withStatisticsSnapshot(this.pool, async (client) => {
      const prepared = this.prepared;
      const cached =
        prepared &&
        !bySource &&
        scope === null &&
        competition === "regular" &&
        prepared.fingerprint === (await regularRecordFingerprint(client))
          ? prepared.records
          : undefined;
      const selection = bySource ? "source" : "canonical";
      const { seasons: batting, career: careerBatting } = playerSeasonTotals(
        sourceRole === "pitcher"
          ? []
          : ((
              cached?.batting ?? (await readSeasonRows(client, "batting", selection, parameters))
            ).get(player) ?? []),
        PlayerSeasonBattingTotalsSchema,
        PlayerCareerBattingTotalsSchema,
      );
      const { seasons: pitching, career: careerPitching } = playerSeasonTotals(
        sourceRole === "batter"
          ? []
          : ((
              cached?.pitching ?? (await readSeasonRows(client, "pitching", selection, parameters))
            ).get(player) ?? []),
        PlayerSeasonPitchingTotalsSchema,
        PlayerCareerPitchingTotalsSchema,
      );
      if (cached)
        return {
          batting,
          pitching,
          careerBatting,
          careerPitching,
          battingReferences: cached.battingReferences,
          fipReferences: cached.fipReferences,
          pitchingAllowed:
            cached.battingReferences.allowed.get(player) ??
            new Map<number, typeof opposingBattingTotals.static>(),
        };
      const battingReferences =
        competition === "regular"
          ? await readBattingValueReferences(
              client,
              batting.map((row) => row.season),
              pitching.map((row) => row.season),
            )
          : undefined;
      const fipReferences =
        competition === "regular"
          ? await readFipReferences(
              client,
              pitching.map((row) => row.season),
            )
          : undefined;
      const pitchingAllowed = await readSeasonOpposingBatting(
        client,
        parameters,
        bySource,
        pitching.flatMap(({ season: year }) =>
          competition === "regular" &&
          (careerPitching !== undefined ||
            battingReferences?.pitching.has(year) ||
            fipReferences?.has(year))
            ? [year]
            : [],
        ),
      );
      return {
        batting,
        pitching,
        careerBatting,
        careerPitching,
        battingReferences,
        pitchingAllowed,
        fipReferences,
      };
    });
    const battingRows = batting.map((row) => ({
      ...battingStatistics(row),
      relativeBattingValue: relativeBattingValue(row, battingReferences?.batting.get(row.season)),
    }));
    const pitchingRows = pitching.map((row) => {
      const allowed = pitchingAllowed.get(row.season);
      return {
        ...pitchingStatistics(row),
        fip: pitchingFip(row, allowed?.homeRuns, fipReferences?.get(row.season)),
        relativePitchingValue: relativePitchingValue(
          allowed,
          battingReferences?.pitching.get(row.season),
        ),
      };
    });
    return {
      query,
      ...(careerBatting === undefined
        ? {}
        : {
            careerBatting: {
              ...battingStatistics(careerBatting),
              relativeBattingValue: careerRelativeValue(
                battingRows.map((row) => [
                  row.relativeBattingValue,
                  battingValueOpportunities(row),
                ]),
              ),
            },
          }),
      ...(careerPitching === undefined
        ? {}
        : {
            careerPitching: {
              ...pitchingStatistics(careerPitching),
              relativePitchingValue: careerRelativeValue(
                pitchingRows.map((row) => {
                  const allowed = pitchingAllowed.get(row.season);
                  // A missing opposing line with official BF makes that season unsupported.
                  return [
                    row.relativePitchingValue,
                    allowed === undefined ? row.battersFaced : battingValueOpportunities(allowed),
                  ];
                }),
              ),
            },
          }),
      batting: battingRows,
      pitching: pitchingRows,
    };
  }
  public readSourceHash(input: AnalysisScopeQuery) {
    const scope = resolveAnalysisScope(input, "regular");

    return withStatisticsSnapshot(this.pool, (reader) => reader.sourceHash(scope));
  }
  public async battingWithManifest(input: BattingStatisticsQuery) {
    const query = Value.Decode(BattingStatisticsQuerySchema, input);
    return this.battingResponse(query, await this.read(query, "batting"));
  }
  public async pitchingWithManifest(input: PitchingStatisticsQuery) {
    const query = Value.Decode(PitchingStatisticsQuerySchema, input);
    return this.pitchingResponse(query, await this.read(query, "pitching"));
  }
  public async compareBatting(
    first: AnalysisScopeQuery,
    second: AnalysisScopeQuery,
    playerId: string,
  ) {
    const common = { playerId, group: "player" as const, limit: 200, page: 1 };
    const a = Value.Decode(BattingStatisticsQuerySchema, { ...first, ...common });
    const b = Value.Decode(BattingStatisticsQuerySchema, { ...second, ...common });
    const rows = await this.compareRows(first, second, battingSql, playerId);
    return {
      first: this.battingResponse(a, rows.first),
      second: this.battingResponse(b, rows.second),
    };
  }
  public async comparePitching(
    first: AnalysisScopeQuery,
    second: AnalysisScopeQuery,
    playerId: string,
  ) {
    const common = { playerId, group: "player" as const, limit: 200, page: 1 };
    const a = Value.Decode(PitchingStatisticsQuerySchema, { ...first, ...common });
    const b = Value.Decode(PitchingStatisticsQuerySchema, { ...second, ...common });
    const rows = await this.compareRows(first, second, pitchingSql, playerId);
    return {
      first: this.pitchingResponse(a, rows.first),
      second: this.pitchingResponse(b, rows.second),
    };
  }
  private compareRows(
    first: AnalysisScopeQuery,
    second: AnalysisScopeQuery,
    sql: string,
    playerId: string,
  ) {
    return withStatisticsSnapshot(this.pool, async (reader) => {
      const a = resolveAnalysisScope(first, "regular"),
        b = resolveAnalysisScope(second, "regular");
      const firstRows = await this.readRows(reader, a, "player", sql, playerId);
      const secondRows =
        canonicalStringify(a) === canonicalStringify(b)
          ? firstRows
          : await this.readRows(reader, b, "player", sql, playerId);
      return { first: firstRows, second: secondRows };
    });
  }
  private battingResponse(
    query: BattingStatisticsQuery,
    {
      manifest,
      battingReference,
      scope,
      sourceHash,
      rows: totals,
    }: Awaited<ReturnType<PlayerStatisticsRepository["readRows"]>>,
  ) {
    const { group = "player", sort = "ops", minPA = 0, page = 1, limit = 50 } = query;
    const lines = Value.Decode(Type.Array(BattingStatisticsTotalsSchema), totals).map((row) => ({
      ...battingStatistics(row),
      relativeBattingValue: relativeBattingValue(row, battingReference),
    }));
    const ranking = rankBatting(lines, { page, limit, minPA, sort });
    const response = Value.Decode(BattingStatisticsResponseSchema, {
      kind: "batting",
      query,
      scope,
      sourceHash,
      rows: ranking.rows,
      group,
      total: ranking.total,
      page,
      limit,
    });
    return { sourceHash: manifest, response };
  }
  private pitchingResponse(
    query: PitchingStatisticsQuery,
    {
      manifest,
      scope,
      sourceHash,
      rows: totals,
      battingReference,
      pitchingAllowed,
      fipReference,
    }: Awaited<ReturnType<PlayerStatisticsRepository["readRows"]>>,
  ) {
    const { group = "player", sort = "kMinusBbRate", minBF = 0, page = 1, limit = 50 } = query;
    const allowedByTeam = new Map(pitchingAllowed.map((row) => [statisticsIdentityKey(row), row]));
    const lines = Value.Decode(Type.Array(PitchingStatisticsTotalsSchema), totals).map((row) => {
      const allowed = allowedByTeam.get(statisticsIdentityKey(row));
      return {
        ...pitchingStatistics(row),
        fip: pitchingFip(row, allowed?.homeRuns, fipReference),
        relativePitchingValue: relativePitchingValue(allowed, battingReference),
      };
    });
    const ranking = rankPitching(lines, { page, limit, minBF, sort });
    const response = Value.Decode(PitchingStatisticsResponseSchema, {
      kind: "pitching",
      query,
      scope,
      sourceHash,
      rows: ranking.rows,
      group,
      total: ranking.total,
      page,
      limit,
    });
    return { sourceHash: manifest, response };
  }
  private read(
    input: BattingStatisticsQuery | PitchingStatisticsQuery,
    valueRole: "batting" | "pitching",
  ) {
    const { group = "player", playerId, season, competition, dateFrom, dateTo } = input;
    if (group === "team" && playerId !== undefined)
      throw new InvalidAnalysisScopeError("팀 합계 조회에는 선수 조건을 함께 사용할 수 없습니다.");
    const scope = resolveAnalysisScope(
      {
        season,
        ...(competition === undefined ? {} : { competition }),
        ...(dateFrom === undefined ? {} : { dateFrom }),
        ...(dateTo === undefined ? {} : { dateTo }),
      },
      "regular",
    );
    const sql = valueRole === "batting" ? battingSql : pitchingSql;
    return withStatisticsSnapshot(this.pool, (snapshot) =>
      this.readRows(snapshot, scope, group, sql, playerId, valueRole),
    );
  }
  private async readRows(
    snapshot: StatisticsReader,
    scope: AnalysisScope,
    group: "player" | "team",
    sql: string,
    playerId: string | undefined,
    valueRole?: "batting" | "pitching",
  ) {
    const manifest = await snapshot.sourceHash(scope);
    const parameters = [...analysisScopeParameters(scope), group, playerId ?? null];
    const result = await snapshot.query<Record<string, unknown>>(sql, parameters);
    const battingReference =
      valueRole !== undefined && scope.competition === "regular" && result.rows.length > 0
        ? (
            await readBattingValueReferences(
              snapshot,
              valueRole === "batting" ? [scope.season] : [],
              valueRole === "pitching" ? [scope.season] : [],
            )
          )[valueRole].get(scope.season)
        : undefined;
    const fipReference =
      valueRole === "pitching" && scope.competition === "regular" && result.rows.length > 0
        ? (await readFipReferences(snapshot, [scope.season])).get(scope.season)
        : undefined;
    const referenceManifest =
      battingReference !== undefined || fipReference !== undefined
        ? await snapshot.sourceHash({ ...scope, dateFrom: null, dateTo: null })
        : undefined;
    const pitchingAllowed =
      valueRole === "pitching" && (battingReference !== undefined || fipReference !== undefined)
        ? Value.Decode(
            rankingOpposingBattingRows,
            (await snapshot.query<Record<string, unknown>>(rankingOpposingBattingSql, parameters))
              .rows,
          )
        : [];
    const sourceHash = createHash("sha256")
      .update(
        canonicalStringify({
          version: 1,
          manifest,
          group,
          ...(playerId === undefined ? {} : { playerId }),
          ...(referenceManifest === undefined ? {} : { referenceManifest }),
          ...(battingReference === undefined ? {} : { battingReference }),
          ...(fipReference === undefined ? {} : { fipReference }),
          ...(pitchingAllowed.length === 0 ? {} : { pitchingAllowed }),
          rows: result.rows,
        }),
      )
      .digest("hex");

    return {
      scope,
      sourceHash,
      rows: result.rows,
      manifest,
      battingReference,
      pitchingAllowed,
      fipReference,
    };
  }
}
