import {
  pitchQuery,
  type PitchPool,
  type PitchClient,
  type PitchSnapshot,
  withPitchReadSnapshot,
  commonPitchFacts,
  selectedPitchGames,
  commonPitchRows,
  commonAppearances,
  commonTrackedSql,
  commonLastPitches,
} from "./pitch-source.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  canonicalStringify,
  inAnalysisPeriod,
  PitchOutcomeRowSchema,
  TerminalPaRowSchema,
  type AnalysisScope,
  type PitcherHand,
  type PitchOutcomeRow,
  type TerminalPaRow,
} from "@bw/contracts";
import { analysisGameSelection } from "./analysis-scope.js";
import { readGamePitcherHands } from "./pitcher-hands.js";

type WithPitcherHand<T> = T & { readonly pitcherHand?: PitcherHand | null };

export interface PitchOutcomeSnapshot {
  readonly scope: AnalysisScope;
  readonly sourceHash: string;
  readonly rows: readonly WithPitcherHand<PitchOutcomeRow>[];
  readonly plateAppearances: readonly WithPitcherHand<TerminalPaRow>[];
  readonly actorIds?: readonly string[];
}

export interface PitchOutcomeCache {
  get(key: string): Promise<PitchOutcomeSnapshot> | undefined;
  load(key: string, load: () => Promise<PitchOutcomeSnapshot>): Promise<PitchOutcomeSnapshot>;
}

interface PitchOutcomeRead {
  readonly actorId: string;
  readonly role: "pitcher" | "batter";
  readonly cache: PitchOutcomeCache | undefined;
  readonly includeHand: boolean | undefined;
}

/** Physical pitch rows and compiler PA rows are separate reads in one immutable-source snapshot. */
export async function readPitchOutcomes(
  pool: PitchPool,
  scope: AnalysisScope,
  actorId: string,
  role: "pitcher" | "batter",
  cache?: PitchOutcomeCache,
  includeHand?: boolean,
) {
  const read = { actorId, role, cache, includeHand };
  const input = await withPitchReadSnapshot(pool, (snapshot) =>
    readPitchOutcomeInput(snapshot, scope, read),
  );
  return finishPitchOutcomeInput(input, read);
}

export async function readPitchOutcomePair(
  pool: PitchPool,
  firstScope: AnalysisScope,
  secondScope: AnalysisScope,
  actorId: string,
  role: "pitcher" | "batter",
  cache?: PitchOutcomeCache,
  includeHand?: boolean,
) {
  if (
    firstScope.season === secondScope.season &&
    firstScope.competition === secondScope.competition &&
    firstScope.sample === secondScope.sample &&
    firstScope.dateFrom === secondScope.dateFrom &&
    firstScope.dateTo === secondScope.dateTo
  ) {
    const snapshot = await readPitchOutcomes(pool, firstScope, actorId, role, cache, includeHand);
    return { first: snapshot, second: snapshot };
  }
  const read = { actorId, role, cache, includeHand };
  const sharedScope = overlappingReadScope(firstScope, secondScope);
  const [first, second] = await withPitchReadSnapshot(pool, async (snapshot) => {
    const { client, release } = snapshot;
    if (sharedScope === undefined)
      return [
        await readPitchOutcomeInput(snapshot, firstScope, read),
        await readPitchOutcomeInput(snapshot, secondScope, read),
      ] as const;
    const firstIdentity = await readPitchOutcomeIdentity(snapshot, firstScope, read);
    const secondIdentity = await readPitchOutcomeIdentity(snapshot, secondScope, read);
    if (firstIdentity.cached !== undefined || secondIdentity.cached !== undefined)
      return [
        await readKnownPitchOutcomeInput(client, firstIdentity, read),
        await readKnownPitchOutcomeInput(client, secondIdentity, read),
      ] as const;
    const { rows, plateAppearances } = await readScopedPitchOutcomes(client, sharedScope, read);
    await release();
    const forScope = ({ scope, manifest, key, actorIds }: typeof firstIdentity) => ({
      scope,
      manifest,
      key,
      actorIds,
      rows: rows.filter((row) => inAnalysisPeriod(row.gameDate, scope)),
      plateAppearances: plateAppearances.filter((row) => inAnalysisPeriod(row.gameDate, scope)),
    });
    return [forScope(firstIdentity), forScope(secondIdentity)] as const;
  });
  return {
    first: await finishPitchOutcomeInput(first, read),
    second: await finishPitchOutcomeInput(second, read),
  };
}

function overlappingReadScope(
  first: AnalysisScope,
  second: AnalysisScope,
): AnalysisScope | undefined {
  const { season, competition } = first;
  if (
    first.sample !== undefined ||
    second.sample !== undefined ||
    season !== second.season ||
    competition !== second.competition ||
    (first.dateTo !== null && second.dateFrom !== null && first.dateTo < second.dateFrom) ||
    (second.dateTo !== null && first.dateFrom !== null && second.dateTo < first.dateFrom)
  )
    return undefined;
  return {
    season,
    competition,
    dateFrom:
      first.dateFrom === null || second.dateFrom === null
        ? null
        : first.dateFrom < second.dateFrom
          ? first.dateFrom
          : second.dateFrom,
    dateTo:
      first.dateTo === null || second.dateTo === null
        ? null
        : first.dateTo > second.dateTo
          ? first.dateTo
          : second.dateTo,
  };
}

async function readPitchOutcomeInput(
  snapshot: PitchSnapshot,
  scope: AnalysisScope,
  read: PitchOutcomeRead,
) {
  const identity = await readPitchOutcomeIdentity(snapshot, scope, read);
  return readKnownPitchOutcomeInput(snapshot.client, identity, read);
}

async function readPitchOutcomeIdentity(
  snapshot: PitchSnapshot,
  scope: AnalysisScope,
  { actorId, role, cache, includeHand }: PitchOutcomeRead,
) {
  const actorIds =
    scope.sample === undefined ? undefined : await readAnalysisPlayerIds(snapshot.client, actorId);
  if (cache === undefined)
    return {
      scope,
      manifest: await snapshot.sourceHash(scope),
      key: undefined,
      cached: undefined,
      actorIds,
    };
  const { manifest, supplements } = {
    manifest: await snapshot.sourceHash(scope),
    supplements: snapshot.client.snapshot.hash,
  };
  const key = canonicalStringify([
    role,
    actorId,
    manifest,
    supplements,
    ...(actorIds === undefined ? [] : [actorIds]),
    ...(includeHand === undefined ? [] : ["pitcher-hands"]),
  ]);
  return { scope, manifest, key, cached: cache.get(key), actorIds };
}

export async function readAnalysisPlayerIds(client: PitchClient, id: string) {
  const { rows } = await pitchQuery(
    client,
    `SELECT related.source_id AS id FROM stat_players selected JOIN stat_players related USING(player_id) WHERE selected.source_id=$1 ORDER BY related.source_id COLLATE "C"`,
    [id],
  );
  const parsed = Value.Decode(Type.Array(Type.Object({ id: Type.String() })), rows);
  return parsed.length > 1 ? parsed.map((row) => row.id) : undefined;
}

async function readKnownPitchOutcomeInput(
  client: PitchClient,
  { cached, ...identity }: Awaited<ReturnType<typeof readPitchOutcomeIdentity>>,
  read: PitchOutcomeRead,
) {
  if (cached !== undefined) return { cached };
  return {
    ...identity,
    ...(await readScopedPitchOutcomes(client, identity.scope, read, identity.actorIds)),
  };
}

async function readScopedPitchOutcomes(
  client: PitchClient,
  scope: AnalysisScope,
  { actorId, role, includeHand }: PitchOutcomeRead,
  actorIds?: readonly string[],
) {
  const outcomes = await readPitchOutcomeRows(client, scope, actorId, role, undefined, actorIds);
  return includeHand === undefined ? outcomes : withPitcherHands(client, outcomes);
}

async function withPitcherHands(
  client: PitchClient,
  { rows, plateAppearances }: Awaited<ReturnType<typeof readPitchOutcomeRows>>,
) {
  const opponent = (pa: TerminalPaRow) => ({
    ...pa,
    pitcherId: pa.terminalPitcherId ?? pa.pitcherId,
  });
  const handFor = await readGamePitcherHands(client, [...rows, ...plateAppearances.map(opponent)]);
  return {
    rows: rows.map((row) => ({ ...row, pitcherHand: handFor(row) })),
    plateAppearances: plateAppearances.map((row) => ({
      ...row,
      pitcherHand: handFor(opponent(row)),
    })),
  };
}

async function finishPitchOutcomeInput(
  input: Awaited<ReturnType<typeof readKnownPitchOutcomeInput>>,
  { role, actorId, cache }: PitchOutcomeRead,
): Promise<PitchOutcomeSnapshot> {
  // Wait for cache work and hash the full response inputs after returning the connection.
  if (input.cached !== undefined) return input.cached;
  const { scope, manifest, rows, plateAppearances, key, actorIds } = input;
  const snapshot = async () => ({
    scope,
    sourceHash: pitchOutcomeSourceHash(manifest, role, actorIds ?? actorId, rows, plateAppearances),
    rows,
    plateAppearances,
    ...(actorIds === undefined ? {} : { actorIds }),
  });
  return key === undefined || cache === undefined ? snapshot() : cache.load(key, snapshot);
}

function pitchOutcomeSourceHash(
  manifest: string,
  role: "pitcher" | "batter",
  actorId: string | readonly string[],
  rows: readonly PitchOutcomeRow[],
  plateAppearances: readonly TerminalPaRow[],
) {
  return createHash("sha256")
    .update(canonicalStringify({ version: 1, manifest, role, actorId, rows, plateAppearances }))
    .digest("hex");
}

/** Reuses the caller's snapshot when several actor cohorts must be compared. */
export async function readPitchOutcomeRows(
  client: PitchClient,
  scope: AnalysisScope,
  actorId: string,
  role: "pitcher" | "batter",
  opponentId?: string,
  actorIds?: readonly string[],
) {
  const { rows, appearances } = await readPitchOutcomeCohort(
    client,
    scope,
    actorId,
    role,
    opponentId,
    undefined,
    actorIds,
  );
  return { rows, plateAppearances: appearances.map(({ row }) => row) };
}

export interface PitchOutcomeCohort {
  rows: PitchOutcomeRow[];
  appearances: { index: number; row: TerminalPaRow }[];
}

const indexedPaSchema = Type.Array(
  Type.Object(
    { ...TerminalPaRowSchema.properties, paIndex: Type.Integer() },
    { additionalProperties: false },
  ),
);

export async function readPitchOutcomeCohort(
  client: PitchClient,
  scope: AnalysisScope,
  actorId: string,
  role: "pitcher" | "batter",
  opponentId?: string,
  covered?: PitchOutcomeCohort,
  actorIds?: readonly string[],
  opponentIds?: readonly string[],
): Promise<PitchOutcomeCohort> {
  const selection = analysisGameSelection(scope);
  const actorColumn = role === "pitcher" ? "pitcher_id" : "batter_id",
    opponentColumn = role === "pitcher" ? "batter_id" : "pitcher_id",
    parameters = [...selection.parameters, actorIds ?? actorId, opponentIds ?? opponentId ?? null];
  const actor = actorIds === undefined ? "=$5" : "=ANY($5::text[])";
  const opponentMatch = (alias: "p" | "pa") =>
    opponentIds === undefined
      ? `($6::text IS NULL OR ${alias}.${opponentColumn}=$6)`
      : `${alias}.${opponentColumn}=ANY($6::text[])`;
  const opponentPitch =
    covered === undefined ? opponentMatch("p") : `p.${opponentColumn} IS DISTINCT FROM $6::text`;

  const tracked = {
    select: `${"p.effective_stance"} AS stance,p.pitcher_id AS "pitcherId",
        p.pitch_sequence AS "pitchSequence",p.plate_appearance_event_id AS "paId",
        p.pitch_call AS "pitchCall",p.called_strike AS "calledStrike",p.csw,p.in_play AS "inPlay"`,
    pitchPredicate: `p.${actorColumn}${actor} AND ${opponentPitch}`,
  };
  const pitches = await pitchQuery(
    client,
    commonTrackedSql(scope, { ...tracked, profile: true }),
    parameters,
  );
  const coveredAppearances = covered?.appearances.map(({ row }) => ({
    game_id: row.gameId,
    revision: row.revision,
    pa_id: row.paId,
  }));
  const paSource = "pa_facts";
  const paResult = await pitchQuery(
    client,
    `WITH selected_games AS (
      ${selectedPitchGames(scope)}
    ), ${commonPitchFacts + "," + commonAppearances + ","} candidates AS (
      SELECT pa.game_id,pa.revision,pa.start_event_id AS pa_id FROM ${paSource} pa
        JOIN selected_games r USING(game_id,revision) WHERE pa.${actorColumn}${actor}
          AND ${opponentMatch("pa")}
      UNION
      SELECT p.game_id,p.revision,p.plate_appearance_event_id AS pa_id FROM ${"pitch_facts"} p
        JOIN selected_games r USING(game_id,revision) WHERE p.${actorColumn}${actor} AND p.plate_appearance_event_id IS NOT NULL
          AND ${opponentMatch("p")}
    ), selected_pas AS (
      SELECT c.* FROM candidates c
      ${
        coveredAppearances === undefined
          ? ""
          : `WHERE NOT EXISTS (
        SELECT 1 FROM json_to_recordset($7::json) AS cached(game_id text,revision integer,pa_id text)
        WHERE (cached.game_id,cached.revision,cached.pa_id)=(c.game_id,c.revision,c.pa_id)
      )`
      }
    ), ${commonLastPitches + "," + commonPitchRows("TRUE", { after: true, profile: true }, "last_pitches")}
    SELECT pa.game_id AS "gameId",pa.revision,to_char(r.game_date,'YYYY-MM-DD') AS "gameDate",pa.start_event_id AS "paId",pa.plate_appearance_index AS "paIndex",
      pa.batter_id AS "batterId",pa.pitcher_id AS "pitcherId",pa.completed,pa.counts_as_plate_appearance AS "countsAsPa",
      pa.counts_as_at_bat AS "countsAsAb",pa.counts_as_batter_faced AS "countsAsBf",pa.result,
      (NOT COALESCE(pa.is_bunt,FALSE) AND pa.result IS DISTINCT FROM 'intentional_walk' AND
        COALESCE(q.pitch_call NOT IN ('hit_by_pitch','foul_bunt'),TRUE)) AS eligible,
      q.pitch_id AS "pitchId",q.actual AS "terminalActual",q.batter_id AS "terminalBatterId",q.pitcher_id AS "terminalPitcherId",
      q.pitch_type AS "pitchType",${"q.effective_stance"} AS stance,CASE WHEN q.speed_kph > '-Infinity'::float8 AND q.speed_kph < 'Infinity'::float8 THEN q.speed_kph ELSE NULL END AS "speedKph",q.pitch_call AS "pitchCall",q.in_play AS "inPlay",
      q.before_balls AS "beforeBalls",q.before_strikes AS "beforeStrikes",q.after_balls AS "afterBalls",q.after_strikes AS "afterStrikes"
    FROM selected_pas s JOIN ${paSource} pa ON pa.game_id=s.game_id AND pa.revision=s.revision AND pa.start_event_id=s.pa_id
    JOIN selected_games r ON r.game_id=pa.game_id AND r.revision=pa.revision
    LEFT JOIN ${"pitch_rows"} q ON q.game_id=pa.game_id AND q.revision=pa.revision AND q.plate_appearance_event_id=pa.start_event_id
    ${""}
    ${""}
    ORDER BY pa.game_id COLLATE "C",pa.plate_appearance_index`,
    coveredAppearances === undefined
      ? parameters
      : [...selection.parameters, actorIds ?? actorId, null, JSON.stringify(coveredAppearances)],
  );
  const rows = Value.Decode(Type.Array(PitchOutcomeRowSchema), pitches.rows);
  const appearances = Value.Decode(indexedPaSchema, paResult.rows).map(({ paIndex, ...row }) => ({
    index: paIndex,
    row,
  }));
  if (covered === undefined) return { rows, appearances };

  const compareId = (first: string, second: string) =>
    Buffer.compare(Buffer.from(first), Buffer.from(second));
  return {
    rows: [...covered.rows, ...rows].sort(
      (a, b) => compareId(a.gameId, b.gameId) || a.pitchSequence - b.pitchSequence,
    ),
    appearances: [...covered.appearances, ...appearances].sort(
      (a, b) => compareId(a.row.gameId, b.row.gameId) || a.index - b.index,
    ),
  };
}
