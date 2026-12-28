import {
  ReplayManifestSchema,
  RevisionCatalogSchema,
  SubstitutionEventSchema,
  type ReplayCatalogQuery,
  type BatterStrikeZone,
} from "@bw/contracts";
import { resolveBatterStrikeZone, type GameState } from "@bw/game-core";
import { Value } from "@sinclair/typebox/value";
import type { Pool } from "pg";
import { PersistenceIntegrityError } from "./errors.js";
import { linkedReplayTracking } from "./projection-replay.js";
import type { ProjectionRow } from "./projection.js";
import {
  boolean,
  findingSeverity,
  group,
  half,
  nullableText,
  number,
  pitchMetadataFromRow,
  relayEventKind,
  requiredSingle,
  runnerMovementReason,
  runnerOutKind,
  runnerOutcome,
  side,
  text,
} from "./projection-values.js";
import { readReplayCatalogCalendar, readReplayCatalogPage } from "./revision-catalog-repository.js";
import { GameRevisionNotFoundError } from "./revision-types.js";
import { withCommonSnapshot, type CommonReader } from "./statistics-source.js";

type Source = { pool: Pool; datasetId: string };

export class CommonReplayRepository {
  constructor(private readonly source: Source) {}
  catalog(query: ReplayCatalogQuery) {
    return withCommonSnapshot(this.source, (client) => readReplayCatalogPage(client, query));
  }
  calendar() {
    return withCommonSnapshot(this.source, (client) => readReplayCatalogCalendar(client));
  }
  revisions(gameId: string) {
    return withCommonSnapshot(this.source, async ({ raw, snapshot }) => {
      const { rows } = await raw.query<ProjectionRow>(
        `SELECT source_revision AS revision,document_hash AS "documentHash", projection_hash AS "projectionHash",true AS sealed,
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
    to_char(sealed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "sealedAt",
    source_revision=1 AS original,is_current AS current
    FROM analysis_v1.game_history WHERE dataset_id=$1 AND snapshot_id=$2 AND unit_id=$3 ORDER BY source_revision`,
        [snapshot.dataset, snapshot.id, gameId],
      );
      if (!rows.length) throw new GameRevisionNotFoundError(gameId, null);
      const current = requiredSingle(
        rows.filter((r) => r.current),
        "current revision",
      );
      return Value.Decode(RevisionCatalogSchema, {
        gameId,
        currentRevision: current.revision,
        revisions: rows,
      });
    });
  }
  // Check the publication even for a cache hit. A miss reads the same pinned snapshot.
  withReplay<T>(
    gameId: string,
    revision: number,
    read: (snapshot: string, load: () => ReturnType<typeof loadReplay>) => Promise<T>,
  ) {
    return withCommonSnapshot(this.source, (client, release) =>
      read(client.snapshot.hash, async () => {
        const data = await loadReplay(client, gameId, revision);
        await release();
        return data;
      }),
    );
  }
}

async function loadReplay({ raw, snapshot }: CommonReader, gameId: string, revision: number) {
  const history = [snapshot.dataset, snapshot.id, gameId, revision];
  const { rows } = await raw.query<ProjectionRow>(
    `SELECT h.facts_dataset_id,h.facts_revision,h.facts_snapshot_id,h.document_hash,h.projection_hash,h.relay_count,
  g.season,to_char(g.official_date,'YYYY-MM-DD') AS game_date,g.status,g.final_state_id,r.warning_count,r.blocking_count,
  u.sealed_at IS NOT NULL AND u.source_revision=h.source_revision::text AND
  u.source_document_hash=h.document_hash AND u.source_projection_hash=h.projection_hash AND
  r.source_revision=h.source_revision AND r.source_document_hash=h.document_hash AND r.source_projection_hash=h.projection_hash AS bound
  FROM analysis_v1.game_history h
  LEFT JOIN analysis_v1.snapshot_member m ON m.dataset_id=h.facts_dataset_id AND m.snapshot_id=h.facts_snapshot_id AND m.unit_id=h.unit_id AND m.revision=h.facts_revision
  LEFT JOIN analysis_v1.unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(m.dataset_id,m.unit_id,m.revision)
  LEFT JOIN analysis_v1.game g ON (g.dataset_id,g.unit_id,g.revision)=(m.dataset_id,m.unit_id,m.revision)
  LEFT JOIN analysis_v1.source_run r ON (r.dataset_id,r.unit_id,r.revision)=(m.dataset_id,m.unit_id,m.revision)
  WHERE h.dataset_id=$1 AND h.snapshot_id=$2 AND h.unit_id=$3 AND h.source_revision=$4`,
    history,
  );
  if (!rows.length) throw new GameRevisionNotFoundError(gameId, revision);
  const h = requiredSingle(rows, "game_history");
  if (h.bound !== true || h.blocking_count !== 0)
    throw new PersistenceIntegrityError("재생 판본의 봉인 또는 원본 해시가 일치하지 않습니다.");
  const keys = [text(h.facts_dataset_id), gameId, number(h.facts_revision)];
  const facts = async (sql: string) => (await raw.query<ProjectionRow>(sql, keys)).rows;
  const scope = "dataset_id=$1 AND unit_id=$2 AND revision=$3";
  const teams = await facts(
    `SELECT side,team_id,display_name FROM analysis_v1.game_team WHERE ${scope}`,
  );
  function team(which: string) {
    const t = requiredSingle(
      teams.filter((r) => r.side === which),
      which,
    );
    return { teamId: text(t.team_id), name: text(t.display_name) };
  }
  const positions = group(
    await facts(
      `SELECT side,player_id,field_position FROM analysis_v1.roster_position WHERE ${scope} ORDER BY position_order`,
    ),
    playerKey,
  );
  const participants = await facts(
    `SELECT side,player_id,display_name,batting_order,starter FROM analysis_v1.participant WHERE ${scope} ORDER BY side,roster_order`,
  );
  const roster = (which: string) =>
    participants
      .filter((r) => r.side === which)
      .map((r) => ({
        playerId: text(r.player_id),
        name: text(r.display_name),
        starter: boolean(r.starter),
        battingOrder: r.batting_order === null ? null : number(r.batting_order),
        positions: (positions.get(playerKey(r)) ?? []).map((p) => text(p.field_position)),
      }));
  const subs = group(
    await facts(
      `SELECT event_id,side,role,incoming_player_id,outgoing_player_id,batting_order,field_position FROM analysis_v1.substitution WHERE ${scope}`,
    ),
    (r) => text(r.event_id),
  );
  const events = (
    await raw.query<ProjectionRow>(
      `SELECT event_id,kind,event_seq,relay_text,play_seq,relay_order FROM analysis_v1.replay_event
 WHERE dataset_id=$1 AND snapshot_id=$2 AND unit_id=$3 AND source_revision=$4 AND facts_dataset_id=$5 AND facts_revision=$6 AND facts_snapshot_id=$7 ORDER BY event_seq`,
      [...history, keys[0], keys[2], text(h.facts_snapshot_id)],
    )
  ).rows;
  if (events.length !== h.relay_count)
    throw new PersistenceIntegrityError("재생 원문 수가 판본과 일치하지 않습니다.");
  const relayEvents = events.map((r, index) => {
    if (r.event_seq !== index)
      throw new PersistenceIntegrityError("재생 원문 순번이 연속되지 않습니다.");
    const eventId = text(r.event_id),
      kind = relayEventKind(r.kind);
    return {
      eventId,
      kind,
      sequence: index,
      relayText: nullableText(r.relay_text),
      substitution:
        kind === "substitution"
          ? substitution(requiredSingle(subs.get(eventId) ?? [], "substitution"))
          : null,
    };
  });
  const byPlay = group(events, (r) => String(number(r.play_seq)));
  const states = readStates(
    await facts(`SELECT s.*,p.start_event_id FROM (SELECT * FROM analysis_v1.game_state WHERE ${scope}) s
 LEFT JOIN analysis_v1.plate_appearance p ON (p.dataset_id,p.unit_id,p.revision,p.pa_id)=(s.dataset_id,s.unit_id,s.revision,s.active_pa_id)`),
    await facts(
      `SELECT state_id,base_no,runner_id,responsible_pitcher_id FROM analysis_v1.occupied_base WHERE ${scope}`,
    ),
  );
  const moves = group(
    await facts(
      `SELECT play_id,movement_id,source_event_id,runner_id,from_base,to_base,outcome,out_kind,supersedes_third_out,responsible_pitcher_id,derived,reason FROM analysis_v1.movement WHERE ${scope} ORDER BY move_seq`,
    ),
    (r) => text(r.play_id),
  );
  const plays = (
    await facts(
      `SELECT play_id,play_seq,kind,inning,half,applied,before_state_id,after_state_id FROM analysis_v1.play WHERE ${scope} ORDER BY play_seq`,
    )
  ).map((r, index) => {
    const playId = text(r.play_id);
    const links = byPlay.get(String(index)) ?? [];
    const first = links[0];
    if (!first || r.play_seq !== index || links.some((e, i) => e.relay_order !== i))
      throw new PersistenceIntegrityError("재생 플레이와 원문 순번이 일치하지 않습니다.");
    return {
      playId,
      sequence: number(first.event_seq),
      kind: relayEventKind(r.kind),
      inning: number(r.inning),
      half: half(r.half),
      applied: boolean(r.applied),
      relayEventIds: links.map((e) => text(e.event_id)),
      before: states(r.before_state_id),
      after: states(r.after_state_id),
      movements: (moves.get(playId) ?? []).map((m) => movement(m, links)),
    };
  });
  if (byPlay.size !== plays.length)
    throw new PersistenceIntegrityError("플레이에 연결되지 않은 재생 원문입니다.");
  const pitches =
    await facts(`SELECT p.pitch_id,p.actual,p.pitch_type_raw AS pitch_type,p.speed_kph,d.height_cm
 FROM (SELECT * FROM analysis_v1.pitch WHERE ${scope}) p
 LEFT JOIN analysis_v1.player_decision d ON (d.dataset_id,d.unit_id,d.revision,d.player_id)=(p.dataset_id,p.unit_id,p.revision,p.batter_id)
 ORDER BY p.pitch_seq`);
  const strikeZones = new Map<string, BatterStrikeZone>();
  const pitchFacts = pitches.map((r) => {
    const pitchId = text(r.pitch_id);
    if (boolean(r.actual)) {
      const zone = resolveBatterStrikeZone(
        number(h.season),
        r.height_cm === null ? null : number(r.height_cm),
      );
      if (zone) strikeZones.set(pitchId, zone);
    }
    return { pitchId, ...pitchMetadataFromRow(r) };
  });
  const trackingCandidates = (
    await facts(`SELECT l.pitch_id,l.tracking_id,o.source_endpoint,o.source_block_index,o.source_row_index,
 t.source_pitch_id,t.source_pitch_ordinal,t.tracking_seq AS tracking_sequence,t.pitcher_id,t.batter_id,t.observed_at,t.observed_stance AS stance,
 t.x0,t.y0,t.z0,t.vx0,t.vy0,t.vz0,t.ax,t.ay,t.az,t.cross_plate_x,t.cross_plate_y,t.source_zone_top AS top_sz,t.source_zone_bottom AS bottom_sz,
 p.inning,p.half,p.source_pa_id AS plate_appearance_event_id
 FROM analysis_v1.pitch_tracking l
 LEFT JOIN analysis_v1.tracking t USING(dataset_id,unit_id,revision,tracking_id)
 LEFT JOIN analysis_v1.tracking_origin o USING(dataset_id,unit_id,revision,tracking_id)
 LEFT JOIN analysis_v1.pitch p USING(dataset_id,unit_id,revision,pitch_id)
 WHERE ${scope} ORDER BY t.tracking_seq`)
  ).map((r) => linkedReplayTracking(r, r, text(r.pitch_id)));
  const findings = (
    await facts(`SELECT severity FROM analysis_v1.source_issue WHERE ${scope} ORDER BY issue_index`)
  ).map((r) => ({ severity: findingSeverity(r.severity) }));
  if (findings.length !== h.warning_count || findings.some((f) => f.severity === "blocking"))
    throw new PersistenceIntegrityError("재생 판본 검증 결과가 일치하지 않습니다.");
  return {
    revision,
    documentHash: text(h.document_hash),
    projectionHash: text(h.projection_hash),
    strikeZones,
    source: {
      gameId,
      gameDate: text(h.game_date),
      status: Value.Decode(ReplayManifestSchema.properties.status, h.status),
      teams: { away: team("away"), home: team("home") },
      rosters: { away: roster("away"), home: roster("home") },
      relayEvents,
      trackingCandidates,
    },
    compiled: { plays, finalState: states(h.final_state_id), pitchFacts, findings },
  };
}

function playerKey(r: ProjectionRow) {
  return JSON.stringify([side(r.side), text(r.player_id)]);
}

function substitution(r: ProjectionRow) {
  return Value.Decode(SubstitutionEventSchema.properties.payload, {
    side: r.side,
    role: r.role,
    incomingPlayerId: r.incoming_player_id,
    ...(r.outgoing_player_id === null ? {} : { outgoingPlayerId: r.outgoing_player_id }),
    ...(r.batting_order === null ? {} : { battingOrder: r.batting_order }),
    ...(r.field_position === null ? {} : { fieldPosition: r.field_position }),
  });
}

export function readStates(rows: ProjectionRow[], occupied: ProjectionRow[]) {
  const states = group(rows, (r) => text(r.state_id)),
    bases = group(occupied, (r) => text(r.state_id));
  return (id: unknown) => {
    const r = requiredSingle(states.get(text(id)) ?? [], "game_state");
    const slots = bases.get(text(id)) ?? [];
    const occupant = (base: number) => {
      const match = slots.filter((s) => s.base_no === base);
      if (!(number(r.base_mask) & (1 << (base - 1)))) {
        if (match.length)
          throw new PersistenceIntegrityError("베이스 점유 상태와 주자 기록이 다릅니다.");
        return null;
      }
      const b = requiredSingle(match, "occupied_base");
      return { runnerId: text(b.runner_id), responsiblePitcherId: text(b.responsible_pitcher_id) };
    };
    const runners: GameState["bases"] = [occupant(1), occupant(2), occupant(3)];
    return {
      inning: number(r.inning),
      half: half(r.half),
      halfActive: boolean(r.half_active),
      balls: number(r.balls),
      strikes: number(r.strikes),
      outs: number(r.outs),
      bases: runners,
      awayScore: number(r.away_score),
      homeScore: number(r.home_score),
      activePitchers: {
        away: nullableText(r.active_away_pitcher_id),
        home: nullableText(r.active_home_pitcher_id),
      },
      activePlateAppearance:
        r.active_pa_id === null
          ? null
          : {
              startEventId: text(r.start_event_id),
              currentBatterId: text(r.batter_id),
              currentPitcherId: text(r.pitcher_id),
              actualPitchCount: number(r.pa_actual_pitches),
            },
    };
  };
}

export function movement(r: ProjectionRow, links: ProjectionRow[]) {
  const derived = boolean(r.derived),
    sourceEventId = nullableText(r.source_event_id);
  // The compiler assigns sequence zero to the automatic batter movement. move_seq is its position within the play.
  const sequence = derived
    ? 0
    : number(
        requiredSingle(
          links.filter((e) => e.event_id === sourceEventId),
          "runner_advance",
        ).event_seq,
      );
  return {
    movementId: text(r.movement_id),
    sourceEventId,
    runnerId: text(r.runner_id),
    fromBase: number(r.from_base),
    toBase: number(r.to_base),
    outcome: runnerOutcome(r.outcome),
    ...(r.out_kind === null ? {} : { outKind: runnerOutKind(r.out_kind) }),
    ...(r.supersedes_third_out === null
      ? {}
      : { supersedesThirdOut: boolean(r.supersedes_third_out) }),
    responsiblePitcherId: text(r.responsible_pitcher_id),
    reason: runnerMovementReason(r.reason),
    derived,
    sequence,
  };
}
