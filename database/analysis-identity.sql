CREATE SCHEMA identity_store;
REVOKE ALL ON SCHEMA identity_store FROM PUBLIC;

CREATE TABLE identity_store.link (
 LIKE analysis_v1.identity_link,
 identity_key text COLLATE "C" NOT NULL,
 catalog_id text COLLATE "C" NOT NULL,
 resolution text COLLATE "C" NOT NULL,
 PRIMARY KEY (dataset_id,snapshot_id,entity_kind,entity_id),
 UNIQUE (dataset_id,snapshot_id,entity_kind,identity_key),
 CHECK (entity_kind IN ('player','team') AND canonical_id IS NOT NULL AND evidence_id IS NOT NULL AND mapping_version IS NOT NULL),
 FOREIGN KEY(dataset_id,snapshot_id,entity_kind,canonical_id) REFERENCES identity_store.link,
 FOREIGN KEY(dataset_id,evidence_id) REFERENCES analysis_v1.evidence
);
CREATE TABLE identity_store.season (
 LIKE analysis_v1.player_season,
 PRIMARY KEY(dataset_id,snapshot_id,player_id,season,team_id),
 FOREIGN KEY(dataset_id,player_id) REFERENCES analysis_v1.player,
 FOREIGN KEY(dataset_id,team_id) REFERENCES analysis_v1.team
);
CREATE TABLE identity_store.span (
 dataset_id text COLLATE "C", snapshot_id text COLLATE "C",player_id text COLLATE "C",
 season integer,team_id text COLLATE "C",first_seen date,last_seen date NOT NULL,games integer NOT NULL,stint_order integer,
 PRIMARY KEY(dataset_id,snapshot_id,player_id,season,team_id,first_seen),
 CHECK (first_seen<=last_seen AND games>0),
 FOREIGN KEY(dataset_id,player_id) REFERENCES analysis_v1.player,
 FOREIGN KEY(dataset_id,team_id) REFERENCES analysis_v1.team
);
CREATE TABLE identity_store.profile (
 dataset_id text COLLATE "C", snapshot_id text COLLATE "C", player_id text COLLATE "C",
 display_name text COLLATE "C" NOT NULL,birth_year integer,first_season integer,last_season integer,
 evidence_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id,player_id),
 FOREIGN KEY(dataset_id,player_id) REFERENCES analysis_v1.player,
 FOREIGN KEY(dataset_id,evidence_id) REFERENCES analysis_v1.evidence
);
CREATE TABLE identity_store.club (
 dataset_id text COLLATE "C", snapshot_id text COLLATE "C", player_id text COLLATE "C",
 club_order integer,club_name text COLLATE "C" NOT NULL,joined_on date,
 PRIMARY KEY(dataset_id,snapshot_id,player_id,club_order),
 FOREIGN KEY(dataset_id,snapshot_id,player_id) REFERENCES identity_store.profile
);
CREATE TABLE identity_store.registry (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",season integer,revision integer NOT NULL,source_bundle_hash text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id,season),UNIQUE(dataset_id,snapshot_id,season,revision)
);
CREATE TABLE identity_store.stint (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",season integer,revision integer NOT NULL,
 stint_sequence integer,stint_kind text COLLATE "C" NOT NULL,player_identity_key text COLLATE "C" NOT NULL,
 team_identity_key text COLLATE "C" NOT NULL,player_catalog_id text COLLATE "C" NOT NULL,team_catalog_id text COLLATE "C" NOT NULL,
 valid_from date,valid_to date,left_censored boolean NOT NULL,right_censored boolean NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id,season,stint_sequence),
 FOREIGN KEY(dataset_id,snapshot_id,season,revision) REFERENCES identity_store.registry(dataset_id,snapshot_id,season,revision),
 CHECK(valid_from IS NULL OR valid_to IS NULL OR valid_from<valid_to)
);
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['link','season','span','profile','club','registry','stint'] LOOP
  EXECUTE format('ALTER TABLE identity_store.%I ADD FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot',rel);
  EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON identity_store.%I FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history()',rel);
  EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON identity_store.%I FOR EACH ROW EXECUTE FUNCTION analysis_v1.protect_history(''snapshot'')',rel);
 END LOOP;
END $$;

CREATE OR REPLACE VIEW analysis_v1.identity_link AS
SELECT dataset_id,snapshot_id,entity_kind,entity_id,canonical_id,mapping_version,evidence_id,confidence FROM identity_store.link;
CREATE VIEW analysis_v1.identity_source AS
SELECT dataset_id,snapshot_id,entity_kind,entity_id,identity_key,catalog_id,resolution FROM identity_store.link;
CREATE OR REPLACE VIEW analysis_v1.player_season AS SELECT * FROM identity_store.season;
CREATE VIEW analysis_v1.player_club_span AS SELECT * FROM identity_store.span;
CREATE VIEW analysis_v1.player_profile AS SELECT * FROM identity_store.profile;
CREATE VIEW analysis_v1.player_career_club AS SELECT * FROM identity_store.club;
CREATE VIEW analysis_v1.registration_season AS SELECT * FROM identity_store.registry;
CREATE VIEW analysis_v1.registration_stint AS SELECT * FROM identity_store.stint;

CREATE OR REPLACE VIEW analysis_v1.player_context AS
SELECT r.dataset_id,b.snapshot_id,r.unit_id,b.revision,r.player_id,r.registered_stance,r.throwing_hand,r.height_cm,
       coalesce(r.birth_year,p.birth_year) AS birth_year
FROM pitch_store.player_context r
JOIN pitch_store.context b ON (r.dataset_id,r.unit_id,r.revision,r.batch)=(b.dataset_id,b.unit_id,b.source_revision,b.batch)
LEFT JOIN identity_store.link l ON (l.dataset_id,l.snapshot_id,l.entity_kind,l.entity_id)=(r.dataset_id,b.snapshot_id,'player',r.player_id)
LEFT JOIN identity_store.profile p ON (p.dataset_id,p.snapshot_id,p.player_id)=(l.dataset_id,l.snapshot_id,l.canonical_id);
