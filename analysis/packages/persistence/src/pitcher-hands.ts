import { pitchQuery, type PitchClient } from "./pitch-source.js";
import { PitcherHandSchema, type PitcherHand } from "@bw/contracts";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
interface PitcherInGame {
  readonly gameId: string;
  readonly revision: number;
  readonly pitcherId: string | null;
}
const key = ({ gameId, revision, pitcherId }: PitcherInGame) =>
  JSON.stringify([gameId, revision, pitcherId]);
const evidenceSchema = Type.Array(
  Type.Object(
    {
      gameId: Type.String({ minLength: 1 }),
      revision: Type.Integer({ minimum: 1 }),
      pitcherId: Type.String({ minLength: 1 }),
      declaration: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      officialHand: Type.Union([PitcherHandSchema, Type.Null()]),
    },
    { additionalProperties: false },
  ),
);

export async function readGamePitcherHands(client: PitchClient, targets: readonly PitcherInGame[]) {
  const wanted = [
    ...new Map(
      targets.flatMap((row) => (row.pitcherId === null ? [] : ([[key(row), row]] as const))),
    ).values(),
  ];
  const hands = new Map<string, PitcherHand | null>();
  if (wanted.length) {
    const { rows } = await pitchQuery(
      client,
      `SELECT r.game_id AS "gameId",r.source_revision AS revision,d.player_id AS "pitcherId",NULL AS declaration,d.throwing_hand AS "officialHand"
 FROM stat_games r JOIN analysis_v1.player_decision d ON d.dataset_id=r.dataset_id AND d.unit_id=r.game_id AND d.revision=r.revision
 JOIN unnest($1::text[],$2::integer[],$3::text[]) AS target(game_id,revision,pitcher_id)
 ON target.game_id=r.game_id AND target.revision=r.source_revision AND target.pitcher_id=d.player_id`,
      [wanted.map((r) => r.gameId), wanted.map((r) => r.revision), wanted.map((r) => r.pitcherId)],
    );
    for (const row of Value.Decode(evidenceSchema, rows)) hands.set(key(row), row.officialHand);
  }
  return (pitch: PitcherInGame) => hands.get(key(pitch)) ?? null;
}
