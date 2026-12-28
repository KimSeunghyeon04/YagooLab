import {
  PlayerDirectorySchema,
  OfficialPlayerCareerSchema,
  type OfficialPlayerBirthYear,
  type OfficialPlayerCareerRecord,
} from "@bw/contracts";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  withStatisticsSnapshot,
  type StatisticsSource,
  type StatisticsReader,
} from "./statistics-source.js";

const directoryQuery = `WITH appearances AS (
  SELECT game_id,revision,side,player_id,player_identity_key,coalesce(plate_appearances,at_bats) AS plate_appearances,0 AS pitches
  FROM stat_batting WHERE coalesce(plate_appearances,at_bats)>0
  UNION ALL
  SELECT game_id,revision,side,player_id,player_identity_key,0,coalesce(pitches,batters_faced,outs_recorded)
  FROM stat_pitching WHERE coalesce(pitches,batters_faced,outs_recorded)>0
), details AS (
  SELECT i.player_id AS identity,f.player_id,f.game_id,f.revision,f.side,
    f.plate_appearances AS pa,f.pitches,
    r.season,r.game_date,t.team_name,s.player_name,s.roster_index
  FROM appearances f
  JOIN stat_games r USING(game_id,revision)
  JOIN stat_players i ON i.identity_key=f.player_identity_key
  JOIN stat_teams t
    ON t.game_id=f.game_id AND t.revision=f.revision AND t.side=f.side
  LEFT JOIN stat_roster s
    ON s.game_id=f.game_id AND s.revision=f.revision AND s.side=f.side AND s.player_id=f.player_id
), positions AS (
  SELECT d.identity,d.game_id,p.position
  FROM details d JOIN stat_positions p USING(game_id,revision,side,roster_index)
  WHERE p.position IS NOT NULL AND p.position NOT IN ('투수','선발투수','1','P','SP','RP')
  UNION ALL
  SELECT identity,game_id,'투수' FROM details WHERE pitches>0
), ranked_positions AS (
  SELECT identity,position,rank() OVER (PARTITION BY identity ORDER BY count(DISTINCT game_id) DESC)
    AS position_rank
  FROM positions GROUP BY identity,position
), primary_positions AS (
  SELECT identity,CASE WHEN count(*)=1 THEN min(position) END AS position
  FROM ranked_positions WHERE position_rank=1 GROUP BY identity
), allstar_games AS MATERIALIZED (
  SELECT game_id,revision FROM stat_games WHERE competition='allstar'
), team_changes AS (
  SELECT identity,team_name,game_date,game_id,side,
    lag(team_name) OVER (PARTITION BY identity ORDER BY game_date,game_id COLLATE "C",side) AS previous_team
  FROM details d
  WHERE NOT EXISTS (
    SELECT 1 FROM allstar_games a WHERE a.game_id=d.game_id AND a.revision=d.revision
  )
), team_histories AS (
  SELECT identity,array_agg(team_name ORDER BY game_date,game_id COLLATE "C",side) AS teams
  FROM team_changes
  WHERE team_name IS DISTINCT FROM previous_team
  GROUP BY identity
), player_seasons AS (
  SELECT identity,player_id,season,
    (array_agg(player_name ORDER BY game_date DESC,game_id COLLATE "C" DESC,side)
      FILTER (WHERE player_name IS NOT NULL))[1] AS name,
    max(game_date) AS last_date,
    sum(pa)::integer AS pa,sum(pitches)::integer AS pitches
  FROM details
  GROUP BY identity,player_id,season
)
SELECT s.identity,s.player_id AS "sourceId",s.season,s.name,coalesce(h.teams,'{}') AS teams,
  s.pa,s.pitches,p.position AS "primaryPosition"
FROM player_seasons s LEFT JOIN team_histories h USING(identity) LEFT JOIN primary_positions p USING(identity)
ORDER BY s.last_date DESC,s.identity COLLATE "C",s.player_id COLLATE "C"`;
const rowSchema = Type.Object(
  {
    identity: Type.String(),
    sourceId: Type.String(),
    season: Type.Integer(),
    name: Type.Union([Type.String(), Type.Null()]),
    teams: Type.Array(Type.String()),
    pa: Type.Integer({ minimum: 0 }),
    pitches: Type.Integer({ minimum: 0 }),
    primaryPosition: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
type DirectoryRow = Static<typeof rowSchema>;
const directoryRowsSchema = Type.Array(rowSchema);

export class PlayerDirectoryRepository {
  private currentDirectory?: { fingerprint: string; groups: Promise<Map<string, DirectoryRow[]>> };
  public constructor(private readonly pool: StatisticsSource) {}

  public async prepare() {
    await withStatisticsSnapshot(this.pool, (reader) => this.readGroups(reader));
  }

  public async list() {
    return withStatisticsSnapshot(this.pool, async (reader) => {
      const players = await this.readGroups(reader);
      const snapshot = reader.snapshot;
      if (!snapshot) throw Error("Missing directory snapshot");
      if (!snapshot.profiles || !snapshot.identities) return directoryEntries(players, [], []);
      const { rows } = await reader.raw.query(
        `SELECT i.catalog_id AS identity,p.display_name AS name,p.birth_year AS "birthYear",
 CASE WHEN p.first_season IS NOT NULL THEN json_build_object('firstSeason',p.first_season,'lastSeason',p.last_season,'clubs',
 (SELECT json_agg(json_build_object('name',c.club_name,'joinedOn',to_char(c.joined_on,'YYYY-MM-DD')) ORDER BY c.club_order)
 FROM analysis_v1.player_career_club c WHERE c.dataset_id=p.dataset_id AND c.snapshot_id=p.snapshot_id AND c.player_id=p.player_id)) END AS career
 FROM analysis_v1.player_profile p JOIN analysis_v1.identity_source i
 ON i.dataset_id=p.dataset_id AND i.snapshot_id=p.snapshot_id AND i.entity_kind='player' AND i.entity_id=p.player_id
 WHERE p.dataset_id=$1 AND p.snapshot_id=$2`,
        [snapshot.dataset, snapshot.id],
      );
      const profiles = new Map(
        Value.Decode(
          Type.Array(
            Type.Object(
              {
                identity: Type.String(),
                name: Type.String(),
                birthYear: Type.Union([Type.Integer(), Type.Null()]),
                career: Type.Union([OfficialPlayerCareerSchema, Type.Null()]),
              },
              { additionalProperties: false },
            ),
          ),
          rows,
        ).map((profile) => [profile.identity, profile]),
      );
      return Value.Decode(
        PlayerDirectorySchema,
        directoryEntries(players, [], []).map((entry) => {
          const profile = profiles.get(entry.identity);
          if (!profile || profile.name !== entry.name) return entry;
          return {
            ...entry,
            ...(profile.career ? { career: profile.career } : {}),
            ...(profile.birthYear ? { birthYear: profile.birthYear } : {}),
          };
        }),
      );
    });
  }

  private async readGroups(client: StatisticsReader): Promise<Map<string, DirectoryRow[]>> {
    const fingerprint = client.snapshot.hash;
    const current = this.currentDirectory;
    if (current?.fingerprint === fingerprint) {
      return current.groups;
    }

    const groups = client.query<Record<string, unknown>>(directoryQuery).then(({ rows }) => {
      return directoryGroups(rows);
    });
    const entry = { fingerprint, groups };
    this.currentDirectory = entry;
    try {
      return await groups;
    } catch (error) {
      if (this.currentDirectory === entry) delete this.currentDirectory;
      throw error;
    }
  }
}

// Feature APIs take provider IDs. Pick the observed ID with the most records in this season and role.
function selectSourceId(rows: readonly DirectoryRow[], measure: "pa" | "pitches"): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.sourceId, (counts.get(row.sourceId) ?? 0) + row[measure]);
  let selected: string | null = null;
  let maximum = 0;
  for (const [id, count] of counts) {
    if (count <= maximum) continue;
    maximum = count;
    selected = id;
  }
  return selected;
}

function directoryGroups(rows: unknown) {
  const players = new Map<string, DirectoryRow[]>();
  for (const row of Value.Decode(directoryRowsSchema, rows)) {
    const previous = players.get(row.identity);
    if (previous) previous.push(row);
    else players.set(row.identity, [row]);
  }
  return players;
}

function directoryEntries(
  players: ReadonlyMap<string, DirectoryRow[]>,
  verified: readonly OfficialPlayerCareerRecord[],
  births: readonly OfficialPlayerBirthYear[],
) {
  const byId = new Map(verified.map((record) => [record.playerId, record]));
  const birthByIdentity = new Map(
    births.map(({ playerId, name, birthYear }) => [`${playerId}\u0000${name}`, birthYear]),
  );
  return Value.Decode(
    PlayerDirectorySchema,
    [...players].map(([identity, records]) => {
      const seasonRecords = new Map<number, DirectoryRow[]>();
      for (const row of records) {
        const previous = seasonRecords.get(row.season);
        if (previous) previous.push(row);
        else seasonRecords.set(row.season, [row]);
      }
      const name = records.find((row) => row.name !== null)?.name ?? "이름 미확인";
      const sourceIds = [...new Set(records.map((row) => row.sourceId))];
      const seasons = [...seasonRecords]
        .sort(([a], [b]) => b - a)
        .map(([season, selected]) => ({
          season,
          battingPlayerId: selectSourceId(selected, "pa"),
          pitchingPlayerId: selectSourceId(selected, "pitches"),
        }));
      const candidates = sourceIds.flatMap((id) => {
        const entry = byId.get(id);
        return entry?.name === name.normalize("NFC") &&
          seasons.every(
            ({ season }) => season >= entry.career.firstSeason && season <= entry.career.lastSeason,
          )
          ? [entry.career]
          : [];
      });
      const career = candidates.length === 1 ? candidates[0] : undefined;
      const normalizedName = name.trim().normalize("NFC");
      const years = new Set(
        sourceIds
          .map((id) => birthByIdentity.get(`${id}\u0000${normalizedName}`))
          .filter((year) => year !== undefined),
      );
      const birthYear = years.size === 1 ? years.values().next().value : undefined;
      return {
        identity,
        name,
        primaryPosition: records[0]?.primaryPosition ?? null,
        teams: records[0]?.teams.slice() ?? [],
        sourceIds,
        seasons,
        ...(career === undefined ? {} : { career }),
        ...(birthYear === undefined ? {} : { birthYear }),
      };
    }),
  );
}
