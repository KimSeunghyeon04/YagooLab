import type { Pool, PoolClient } from "pg";
import { identity, type Identity } from "./identity.ts";
import { check } from "./facts.ts";
import { fingerprint } from "./analysis-profile.ts";
import { publishSupplement } from "./supplement.ts";
import { snapshotHeader } from "./detail-publish.ts";

import {
  matchSourceGames,
  identityTables as relations,
  inherit,
} from "./snapshot-inherit.ts";
function mapping(data: Identity) {
  return fingerprint(["identity/1", data.m.adapter_version, data.input.links]);
}
async function prepare(c: PoolClient, { m, input }: Identity, prior: string) {
  const d = m.dataset_id;
  await matchSourceGames(c, d, prior, input.games);
  const links = input.links.map((l) => ({
    ...l,
    mapping_version: m.adapter_version,
    evidence_id: fingerprint([d, m.release_id, l.entity_kind, l.entity_id]),
  }));
  const profiles = input.profiles.map((p) => ({
    ...p,
    evidence_id: fingerprint([d, m.release_id, "profile", p.player_id]),
  }));
  const rows = [
    [
      "link",
      links,
      "entity_kind text,entity_id text,canonical_id text,mapping_version text,evidence_id text,confidence double precision,identity_key text,catalog_id text,resolution text",
    ],
    [
      "profile",
      profiles,
      "player_id text,display_name text,birth_year integer,first_season integer,last_season integer,evidence_id text",
    ],
    [
      "club",
      input.clubs,
      "player_id text,club_order integer,club_name text,joined_on date",
    ],
    [
      "registry",
      input.registry,
      "season integer,revision integer,source_bundle_hash text",
    ],
    [
      "stint",
      input.stints,
      "season integer,revision integer,stint_sequence integer,stint_kind text,player_identity_key text,team_identity_key text,player_catalog_id text,team_catalog_id text,valid_from date,valid_to date,left_censored boolean,right_censored boolean",
    ],
  ] as const;
  for (const [name, values, columns] of rows)
    await c.query(
      `CREATE TEMP TABLE wanted_${name} ON COMMIT DROP AS SELECT * FROM json_to_recordset($1) x(${columns})`,
      [JSON.stringify(values)],
    );
  await c.query(`CREATE UNIQUE INDEX ON wanted_link(entity_kind,entity_id); ANALYZE wanted_link;
 CREATE TEMP TABLE appearances ON COMMIT DROP AS
 SELECT p.unit_id,p.season,p.official_date,p.competition,r.player_id,r.display_name,t.team_id
 FROM proposed p JOIN participant r ON (p.dataset_id,p.unit_id,p.local_rev)=(r.dataset_id,r.unit_id,r.revision)
 JOIN game_team t ON (t.dataset_id,t.unit_id,t.revision,t.side)=(r.dataset_id,r.unit_id,r.revision,r.side)`);
  await c.query("ANALYZE appearances");
  const bad = await c.query(`WITH ids AS (
 SELECT DISTINCT 'player'::text entity_kind,player_id AS entity_id FROM appearances
 UNION ALL SELECT DISTINCT 'team',team_id FROM game_team t JOIN proposed p ON (t.dataset_id,t.unit_id,t.revision)=(p.dataset_id,p.unit_id,p.local_rev))
 SELECT 1 FROM ids FULL JOIN wanted_link USING(entity_kind,entity_id) WHERE ids.entity_id IS NULL OR wanted_link.entity_id IS NULL
 UNION ALL SELECT 1 FROM proposed LEFT JOIN (SELECT unit_id,count(*) n FROM appearances GROUP BY 1) a USING(unit_id) WHERE coalesce(a.n,0)<>roster_size LIMIT 1`);
  check(!bad.rowCount, "Incomplete roster or identity mapping");
  await c.query(`CREATE TEMP TABLE observed ON COMMIT DROP AS
 SELECT a.*,p.canonical_id actor,t.canonical_id club
 FROM appearances a JOIN wanted_link p ON p.entity_kind='player' AND p.entity_id=a.player_id
 JOIN wanted_link t ON t.entity_kind='team' AND t.entity_id=a.team_id
 WHERE a.competition<>'allstar';
 ANALYZE observed;
 -- Collapse only consecutive observations. A missing game is not a departure.
 CREATE TEMP TABLE wanted_span ON COMMIT DROP AS
 WITH days AS (SELECT actor,season,club,official_date,count(DISTINCT unit_id)::int n FROM observed GROUP BY 1,2,3,4),
 boundaries AS (SELECT *,count(*) OVER(PARTITION BY actor,season,official_date)>1 ambiguous,
 lag(club) OVER(PARTITION BY actor,season ORDER BY official_date,club COLLATE "C") prev FROM days),
 grouped AS (SELECT *,bool_or(ambiguous) OVER(PARTITION BY actor,season) uncertain,
 sum((club IS DISTINCT FROM prev)::int) OVER(PARTITION BY actor,season ORDER BY official_date,club COLLATE "C")::int seq FROM boundaries)
 SELECT actor player_id,season,club team_id,min(official_date) first_seen,max(official_date) last_seen,
 sum(n)::int games,CASE WHEN NOT uncertain THEN seq END stint_order
 FROM grouped GROUP BY actor,season,club,uncertain,seq,CASE WHEN uncertain THEN official_date END;
 CREATE TEMP TABLE wanted_season ON COMMIT DROP AS
 WITH ord AS (SELECT player_id,season,team_id,CASE WHEN count(*)=1 THEN min(stint_order) END idx FROM wanted_span GROUP BY 1,2,3),
 latest AS (SELECT *,max(official_date) FILTER(WHERE display_name IS NOT NULL) OVER (PARTITION BY player_id,season,team_id) last_named FROM observed)
 SELECT a.player_id,a.season,a.team_id,
 CASE WHEN count(DISTINCT display_name) FILTER(WHERE official_date=last_named)=1 THEN min(display_name) FILTER(WHERE official_date=last_named) END display_name,
 i.idx stint_order,NULL::date start_date,NULL::date end_date
 FROM latest a JOIN ord i ON (i.player_id,i.season,i.team_id)=(a.actor,a.season,a.club) GROUP BY 1,2,3,i.idx`);
}

async function publish(
  c: PoolClient,
  data: Identity,
  prior: string,
  s: string,
) {
  const { m, input, manifestHash } = data,
    d = m.dataset_id,
    release = m.release_id;
  const added = await c.query(
    "INSERT INTO source_release VALUES($1,$2,$3,$4,$5,$6,'local-only',$7) ON CONFLICT DO NOTHING",
    [
      d,
      release,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      manifestHash,
      m.profile,
    ],
  );
  if (added.rowCount) {
    await c.query(
      "INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count) VALUES ($1,$2,'identity','identity',$3,$4)",
      [
        d,
        release,
        m.content_hash,
        Object.values(input).reduce(
          (n, x) => n + (Array.isArray(x) ? x.length : 0),
          0,
        ),
      ],
    );
    await c.query(
      `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash,source_event_id)
 SELECT $1,evidence_id,$2,'catalog',$3,'identity',$4,identity_key FROM wanted_link
 UNION ALL SELECT $1,evidence_id,$2,'verified_profile',$3,'identity',$5,player_id FROM wanted_profile`,
      [
        d,
        release,
        m.adapter_version,
        m.content_hash,
        fingerprint([input.career_hash, input.birth_hash]),
      ],
    );
  }
  await snapshotHeader(c, m, "identity", prior, s, undefined, mapping(data));
  await inherit(c, d, prior, s, "identity", false);
  for (const name of relations)
    await c.query(
      `INSERT INTO identity_store.${name} SELECT $1,$2,w.* FROM wanted_${name} w`,
      [d, s],
    );
  await c.query(
    `INSERT INTO coverage SELECT dataset_id,$2,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code FROM coverage
 WHERE dataset_id=$1 AND snapshot_id=$3 AND domain NOT IN ('roster_history','identity_link','registration_stint')`,
    [d, s, prior],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,observed_count,reason_code)
 SELECT dataset_id,$1,unit_id,local_rev,'identity_link','available','complete','census',roster_size+2,NULL FROM proposed
 UNION ALL SELECT dataset_id,$1,unit_id,local_rev,'roster_history',CASE WHEN competition='allstar' OR roster_size=0 THEN 'unavailable' ELSE 'partial' END,
 'unknown','filtered',CASE WHEN competition<>'allstar' THEN roster_size END,CASE WHEN competition='allstar' THEN 'exhibition_roster' ELSE 'observed_roster' END FROM proposed
 UNION ALL SELECT p.dataset_id,$1,p.unit_id,p.local_rev,'registration_stint',CASE WHEN r.season IS NULL THEN 'unavailable' ELSE 'partial' END,'unknown','unknown',NULL,CASE WHEN r.season IS NULL THEN 'no_adopted_registry' END
 FROM proposed p LEFT JOIN wanted_registry r USING(season)`,
    [s],
  );
  return 0;
}
async function verify(c: PoolClient, data: Identity, s: string, prior: string) {
  const { m } = data,
    d = m.dataset_id;
  const row = await c.query(
    `SELECT 1 FROM snapshot a JOIN snapshot b ON a.dataset_id=b.dataset_id AND a.previous_snapshot_id=b.snapshot_id
 JOIN source_file f ON f.dataset_id=a.dataset_id AND f.release_id=$4 AND f.content_hash=$5
 WHERE a.dataset_id=$1 AND a.snapshot_id=$2 AND b.snapshot_id=$3 AND a.identities_hash=$6
 AND a.members_hash=b.members_hash AND a.rules_hash=b.rules_hash`,
    [d, s, prior, m.release_id, m.content_hash, mapping(data)],
  );
  check(row.rowCount === 1, "Identity snapshot metadata");
  await inherit(c, d, prior, s, "identity", true);
  for (const name of relations) {
    const diff = await c.query(
      `WITH desired AS (SELECT $1::text dataset_id,$2::text snapshot_id,w.* FROM wanted_${name} w),
 stored AS (SELECT * FROM identity_store.${name} WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM ((TABLE desired EXCEPT ALL TABLE stored) UNION ALL (TABLE stored EXCEPT ALL TABLE desired)) delta LIMIT 1`,
      [d, s],
    );
    check(!diff.rowCount, "Identity readback " + name);
  }
}
export async function importIdentity(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
) {
  const data = identity(dir);
  const report = await publishSupplement(
    pool,
    data,
    prior,
    verifyOnly,
    "identity",
    { prepare, publish, verify },
  );
  const { links, profiles, clubs, stints } = data.input;
  return {
    ...report,
    players: links.filter((x) => x.entity_kind === "player").length,
    teams: links.filter((x) => x.entity_kind === "team").length,
    profiles: profiles.length,
    clubs: clubs.length,
    registrations: stints.length,
  };
}
