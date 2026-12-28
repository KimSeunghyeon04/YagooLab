-- game-base/1. Install once, in an empty dedicated UTF-8 database.
CREATE SCHEMA analysis_v1;
SET LOCAL search_path = analysis_v1, pg_catalog;
REVOKE ALL ON SCHEMA analysis_v1 FROM PUBLIC;

CREATE TABLE dataset (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  league_id text COLLATE "C" NOT NULL CHECK (league_id <> '' AND league_id IS NFC NORMALIZED),
  source_kind text COLLATE "C" NOT NULL CHECK (source_kind <> '' AND source_kind IS NFC NORMALIZED),
  namespace text COLLATE "C" NOT NULL CHECK (namespace <> '' AND namespace IS NFC NORMALIZED),
  synthetic boolean NOT NULL,
  publication_policy text COLLATE "C" NOT NULL CHECK (publication_policy <> '' AND publication_policy IS NFC NORMALIZED),
  notice text COLLATE "C" NOT NULL CHECK (notice <> '' AND notice IS NFC NORMALIZED),
  rights_ref text COLLATE "C" CHECK (rights_ref <> '' AND rights_ref IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id),
  CHECK (publication_policy = 'local-only')
);

CREATE TABLE source_release (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  release_id text COLLATE "C" NOT NULL CHECK (release_id <> '' AND release_id IS NFC NORMALIZED),
  provider_version text COLLATE "C" NOT NULL CHECK (provider_version <> '' AND provider_version IS NFC NORMALIZED),
  acquired_at timestamptz NOT NULL CHECK (isfinite(acquired_at)),
  adapter_version text COLLATE "C" NOT NULL CHECK (adapter_version <> '' AND adapter_version IS NFC NORMALIZED),
  manifest_hash text COLLATE "C" NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  publication_policy text COLLATE "C" NOT NULL CHECK (publication_policy <> '' AND publication_policy IS NFC NORMALIZED),
  scope_text text COLLATE "C" CHECK (scope_text <> '' AND scope_text IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, release_id),
  FOREIGN KEY (dataset_id) REFERENCES dataset (dataset_id),
  CHECK (publication_policy = 'local-only')
);

CREATE TABLE source_file (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  release_id text COLLATE "C" NOT NULL CHECK (release_id <> '' AND release_id IS NFC NORMALIZED),
  file_id text COLLATE "C" NOT NULL CHECK (file_id <> '' AND file_id IS NFC NORMALIZED),
  role text COLLATE "C" NOT NULL CHECK (role <> '' AND role IS NFC NORMALIZED),
  content_hash text COLLATE "C" NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  row_count bigint CHECK (row_count >= 0),
  header_hash text COLLATE "C" CHECK (header_hash ~ '^[0-9a-f]{64}$'),
  display_name text COLLATE "C" CHECK (display_name <> '' AND display_name IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, release_id, file_id),
  FOREIGN KEY (dataset_id, release_id) REFERENCES source_release (dataset_id, release_id)
);

CREATE TABLE unit_revision (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  release_id text COLLATE "C" NOT NULL CHECK (release_id <> '' AND release_id IS NFC NORMALIZED),
  unit_kind text COLLATE "C" NOT NULL CHECK (unit_kind <> '' AND unit_kind IS NFC NORMALIZED),
  source_unit_id text COLLATE "C" NOT NULL CHECK (source_unit_id <> '' AND source_unit_id IS NFC NORMALIZED),
  facts_hash text COLLATE "C" NOT NULL CHECK (facts_hash ~ '^[0-9a-f]{64}$'),
  validation_hash text COLLATE "C" NOT NULL CHECK (validation_hash ~ '^[0-9a-f]{64}$'),
  sealed_at timestamptz NOT NULL CHECK (isfinite(sealed_at)),
  parent_revision integer CHECK (parent_revision >= 0),
  source_revision text COLLATE "C" CHECK (source_revision <> '' AND source_revision IS NFC NORMALIZED),
  source_document_hash text COLLATE "C" CHECK (source_document_hash ~ '^[0-9a-f]{64}$'),
  source_projection_hash text COLLATE "C" CHECK (source_projection_hash ~ '^[0-9a-f]{64}$'),
  available_at timestamptz CHECK (isfinite(available_at)),
  PRIMARY KEY (dataset_id, unit_id, revision),
  FOREIGN KEY (dataset_id, release_id) REFERENCES source_release (dataset_id, release_id),
  FOREIGN KEY (dataset_id, unit_id, parent_revision) REFERENCES unit_revision (dataset_id, unit_id, revision),
  CHECK (unit_kind = 'game'),
  CHECK ((revision = 1 AND parent_revision IS NULL) OR (revision > 1 AND parent_revision IS NOT NULL AND parent_revision = revision - 1))
);

CREATE TABLE snapshot (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  snapshot_id text COLLATE "C" NOT NULL CHECK (snapshot_id <> '' AND snapshot_id IS NFC NORMALIZED),
  contract_version text COLLATE "C" NOT NULL CHECK (contract_version <> '' AND contract_version IS NFC NORMALIZED),
  rules_hash text COLLATE "C" NOT NULL CHECK (rules_hash ~ '^[0-9a-f]{64}$'),
  identities_hash text COLLATE "C" NOT NULL CHECK (identities_hash ~ '^[0-9a-f]{64}$'),
  supplements_hash text COLLATE "C" NOT NULL CHECK (supplements_hash ~ '^[0-9a-f]{64}$'),
  members_hash text COLLATE "C" NOT NULL CHECK (members_hash ~ '^[0-9a-f]{64}$'),
  snapshot_hash text COLLATE "C" NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  sealed_at timestamptz NOT NULL CHECK (isfinite(sealed_at)),
  previous_snapshot_id text COLLATE "C" CHECK (previous_snapshot_id <> '' AND previous_snapshot_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, snapshot_id),
  FOREIGN KEY (dataset_id) REFERENCES dataset (dataset_id),
  FOREIGN KEY (dataset_id, previous_snapshot_id) REFERENCES snapshot (dataset_id, snapshot_id),
  CHECK (contract_version = 'analysis_v1'),
  UNIQUE (dataset_id, snapshot_hash)
);

CREATE TABLE snapshot_member (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  snapshot_id text COLLATE "C" NOT NULL CHECK (snapshot_id <> '' AND snapshot_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (dataset_id, snapshot_id, unit_id),
  FOREIGN KEY (dataset_id, snapshot_id) REFERENCES snapshot (dataset_id, snapshot_id),
  FOREIGN KEY (dataset_id, unit_id, revision) REFERENCES unit_revision (dataset_id, unit_id, revision),
  UNIQUE (dataset_id, snapshot_id, unit_id, revision)
);

CREATE TABLE current_snapshot (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  snapshot_id text COLLATE "C" NOT NULL CHECK (snapshot_id <> '' AND snapshot_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id),
  FOREIGN KEY (dataset_id, snapshot_id) REFERENCES snapshot (dataset_id, snapshot_id)
);

CREATE TABLE evidence (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  evidence_id text COLLATE "C" NOT NULL CHECK (evidence_id <> '' AND evidence_id IS NFC NORMALIZED),
  release_id text COLLATE "C" NOT NULL CHECK (release_id <> '' AND release_id IS NFC NORMALIZED),
  method text COLLATE "C" NOT NULL CHECK (method <> '' AND method IS NFC NORMALIZED),
  transform_version text COLLATE "C" NOT NULL CHECK (transform_version <> '' AND transform_version IS NFC NORMALIZED),
  file_id text COLLATE "C" CHECK (file_id <> '' AND file_id IS NFC NORMALIZED),
  logical_row bigint CHECK (logical_row >= 0),
  source_event_id text COLLATE "C" CHECK (source_event_id <> '' AND source_event_id IS NFC NORMALIZED),
  block_index integer CHECK (block_index >= 0),
  event_index integer CHECK (event_index >= 0),
  source_hash text COLLATE "C" CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz CHECK (isfinite(observed_at)),
  PRIMARY KEY (dataset_id, evidence_id),
  FOREIGN KEY (dataset_id, release_id) REFERENCES source_release (dataset_id, release_id),
  FOREIGN KEY (dataset_id, release_id, file_id) REFERENCES source_file (dataset_id, release_id, file_id),
  CHECK (source_hash IS NOT NULL OR source_event_id IS NOT NULL OR (file_id IS NOT NULL AND logical_row IS NOT NULL))
);

CREATE TABLE validation (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  check_id text COLLATE "C" NOT NULL CHECK (check_id <> '' AND check_id IS NFC NORMALIZED),
  check_version text COLLATE "C" NOT NULL CHECK (check_version <> '' AND check_version IS NFC NORMALIZED),
  status text COLLATE "C" NOT NULL CHECK (status <> '' AND status IS NFC NORMALIZED),
  severity text COLLATE "C" NOT NULL CHECK (severity <> '' AND severity IS NFC NORMALIZED),
  scope_kind text COLLATE "C" NOT NULL CHECK (scope_kind <> '' AND scope_kind IS NFC NORMALIZED),
  subject_hash text COLLATE "C" CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  reason_code text COLLATE "C" CHECK (reason_code <> '' AND reason_code IS NFC NORMALIZED),
  evidence_id text COLLATE "C" CHECK (evidence_id <> '' AND evidence_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, unit_id, revision, check_id),
  FOREIGN KEY (dataset_id, unit_id, revision) REFERENCES unit_revision (dataset_id, unit_id, revision),
  FOREIGN KEY (dataset_id, evidence_id) REFERENCES evidence (dataset_id, evidence_id),
  CHECK (status IN ('pass','fail','not_checked') AND severity IN ('blocking','warning','info') AND NOT (severity='blocking' AND status='fail'))
);

CREATE TABLE coverage (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  snapshot_id text COLLATE "C" NOT NULL CHECK (snapshot_id <> '' AND snapshot_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  domain text COLLATE "C" NOT NULL CHECK (domain <> '' AND domain IS NFC NORMALIZED),
  availability text COLLATE "C" NOT NULL CHECK (availability <> '' AND availability IS NFC NORMALIZED),
  completeness text COLLATE "C" NOT NULL CHECK (completeness <> '' AND completeness IS NFC NORMALIZED),
  population_kind text COLLATE "C" NOT NULL CHECK (population_kind <> '' AND population_kind IS NFC NORMALIZED),
  target_count bigint CHECK (target_count >= 0),
  observed_count bigint CHECK (observed_count >= 0),
  eligible_count bigint CHECK (eligible_count >= 0),
  excluded_count bigint CHECK (excluded_count >= 0),
  reason_code text COLLATE "C" CHECK (reason_code <> '' AND reason_code IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, snapshot_id, unit_id, revision, domain),
  FOREIGN KEY (dataset_id, snapshot_id, unit_id, revision) REFERENCES snapshot_member (dataset_id, snapshot_id, unit_id, revision),
  CHECK (availability IN ('available','partial','unavailable')),
  CHECK (completeness IN ('complete','incomplete','unknown')),
  CHECK (population_kind IN ('census','filtered','unknown')),
  CHECK (eligible_count + excluded_count = target_count)
);

CREATE TABLE player (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  id_namespace text COLLATE "C" NOT NULL CHECK (id_namespace <> '' AND id_namespace IS NFC NORMALIZED),
  source_player_id text COLLATE "C" NOT NULL CHECK (source_player_id <> '' AND source_player_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, player_id),
  FOREIGN KEY (dataset_id) REFERENCES dataset (dataset_id),
  UNIQUE (dataset_id, id_namespace, source_player_id)
);

CREATE TABLE team (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  team_id text COLLATE "C" NOT NULL CHECK (team_id <> '' AND team_id IS NFC NORMALIZED),
  id_namespace text COLLATE "C" NOT NULL CHECK (id_namespace <> '' AND id_namespace IS NFC NORMALIZED),
  source_team_id text COLLATE "C" NOT NULL CHECK (source_team_id <> '' AND source_team_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, team_id),
  FOREIGN KEY (dataset_id) REFERENCES dataset (dataset_id),
  UNIQUE (dataset_id, id_namespace, source_team_id)
);

CREATE TABLE game (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  season integer NOT NULL CHECK (season >= 0),
  official_date date NOT NULL CHECK (isfinite(official_date)),
  status text COLLATE "C" NOT NULL CHECK (status <> '' AND status IS NFC NORMALIZED),
  completion_date date CHECK (isfinite(completion_date)),
  scheduled_start timestamptz CHECK (isfinite(scheduled_start)),
  actual_start timestamptz CHECK (isfinite(actual_start)),
  doubleheader_no integer CHECK (doubleheader_no >= 0),
  scheduled_innings integer CHECK (scheduled_innings >= 0),
  stadium_label text COLLATE "C" CHECK (stadium_label <> '' AND stadium_label IS NFC NORMALIZED),
  end_reason text COLLATE "C" CHECK (end_reason <> '' AND end_reason IS NFC NORMALIZED),
  normal_end boolean,
  final_state_id text COLLATE "C" CHECK (final_state_id <> '' AND final_state_id IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, unit_id, revision),
  FOREIGN KEY (dataset_id, unit_id, revision) REFERENCES unit_revision (dataset_id, unit_id, revision),
  CHECK (status IN ('scheduled','in_progress','final','suspended','cancelled','other','unknown')),
  CHECK (scheduled_innings > 0 AND doubleheader_no > 0 AND season > 0),
  CHECK (final_state_id IS NULL)
);

CREATE TABLE game_team (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  team_id text COLLATE "C" NOT NULL CHECK (team_id <> '' AND team_id IS NFC NORMALIZED),
  display_name text COLLATE "C" NOT NULL CHECK (display_name <> '' AND display_name IS NFC NORMALIZED),
  final_runs integer CHECK (final_runs >= 0),
  PRIMARY KEY (dataset_id, unit_id, revision, side),
  FOREIGN KEY (dataset_id, unit_id, revision) REFERENCES game (dataset_id, unit_id, revision),
  FOREIGN KEY (dataset_id, team_id) REFERENCES team (dataset_id, team_id),
  UNIQUE (dataset_id, unit_id, revision, team_id)
);

CREATE TABLE participant (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  display_name text COLLATE "C" CHECK (display_name <> '' AND display_name IS NFC NORMALIZED),
  roster_order integer CHECK (roster_order >= 0),
  starter boolean,
  batting_order integer CHECK (batting_order >= 0),
  appeared boolean,
  PRIMARY KEY (dataset_id, unit_id, revision, side, player_id),
  FOREIGN KEY (dataset_id, unit_id, revision, side) REFERENCES game_team (dataset_id, unit_id, revision, side),
  FOREIGN KEY (dataset_id, player_id) REFERENCES player (dataset_id, player_id),
  CHECK (batting_order BETWEEN 1 AND 9)
);

CREATE TABLE roster_position (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  position_order integer NOT NULL CHECK (position_order >= 0),
  field_position text COLLATE "C" NOT NULL CHECK (field_position <> '' AND field_position IS NFC NORMALIZED),
  PRIMARY KEY (dataset_id, unit_id, revision, side, player_id, position_order),
  FOREIGN KEY (dataset_id, unit_id, revision, side, player_id) REFERENCES participant (dataset_id, unit_id, revision, side, player_id)
);

CREATE TABLE batting_line (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  plate_appearances integer CHECK (plate_appearances >= 0),
  at_bats integer CHECK (at_bats >= 0),
  runs integer CHECK (runs >= 0),
  hits integer CHECK (hits >= 0),
  doubles integer CHECK (doubles >= 0),
  triples integer CHECK (triples >= 0),
  home_runs integer CHECK (home_runs >= 0),
  runs_batted_in integer CHECK (runs_batted_in >= 0),
  walks integer CHECK (walks >= 0),
  intentional_walks integer CHECK (intentional_walks >= 0),
  hit_by_pitch integer CHECK (hit_by_pitch >= 0),
  strikeouts integer CHECK (strikeouts >= 0),
  sacrifice_bunts integer CHECK (sacrifice_bunts >= 0),
  sacrifice_flies integer CHECK (sacrifice_flies >= 0),
  PRIMARY KEY (dataset_id, unit_id, revision, side, player_id),
  FOREIGN KEY (dataset_id, unit_id, revision, side, player_id) REFERENCES participant (dataset_id, unit_id, revision, side, player_id),
  CHECK (at_bats <= plate_appearances AND hits <= at_bats AND intentional_walks <= walks),
  CHECK (coalesce(doubles,0)::bigint + coalesce(triples,0) + coalesce(home_runs,0) <= hits),
  CHECK (coalesce(at_bats,0)::bigint + coalesce(walks,0) + coalesce(hit_by_pitch,0) + coalesce(sacrifice_bunts,0) + coalesce(sacrifice_flies,0) <= plate_appearances),
  CHECK (num_nonnulls(plate_appearances, at_bats, runs, hits, doubles, triples, home_runs, runs_batted_in, walks, intentional_walks, hit_by_pitch, strikeouts, sacrifice_bunts, sacrifice_flies) > 0)
);

CREATE TABLE pitching_line (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  batters_faced integer CHECK (batters_faced >= 0),
  outs_recorded integer CHECK (outs_recorded >= 0),
  hits integer CHECK (hits >= 0),
  runs integer CHECK (runs >= 0),
  earned_runs integer CHECK (earned_runs >= 0),
  walks integer CHECK (walks >= 0),
  intentional_walks integer CHECK (intentional_walks >= 0),
  hit_by_pitch integer CHECK (hit_by_pitch >= 0),
  strikeouts integer CHECK (strikeouts >= 0),
  pitches integer CHECK (pitches >= 0),
  strikes integer CHECK (strikes >= 0),
  home_runs_allowed integer CHECK (home_runs_allowed >= 0),
  PRIMARY KEY (dataset_id, unit_id, revision, side, player_id),
  FOREIGN KEY (dataset_id, unit_id, revision, side, player_id) REFERENCES participant (dataset_id, unit_id, revision, side, player_id),
  CHECK (strikes <= pitches AND intentional_walks <= walks AND earned_runs <= runs AND home_runs_allowed <= hits),
  CHECK (num_nonnulls(batters_faced, outs_recorded, hits, runs, earned_runs, walks, intentional_walks, hit_by_pitch, strikeouts, pitches, strikes, home_runs_allowed) > 0)
);

CREATE TABLE running_line (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  player_id text COLLATE "C" NOT NULL CHECK (player_id <> '' AND player_id IS NFC NORMALIZED),
  advances integer CHECK (advances >= 0),
  extra_bases_taken integer CHECK (extra_bases_taken >= 0),
  runs integer CHECK (runs >= 0),
  stolen_bases integer CHECK (stolen_bases >= 0),
  caught_stealing integer CHECK (caught_stealing >= 0),
  pickoffs integer CHECK (pickoffs >= 0),
  PRIMARY KEY (dataset_id, unit_id, revision, side, player_id),
  FOREIGN KEY (dataset_id, unit_id, revision, side, player_id) REFERENCES participant (dataset_id, unit_id, revision, side, player_id),
  CHECK (num_nonnulls(advances, extra_bases_taken, runs, stolen_bases, caught_stealing, pickoffs) > 0)
);

CREATE TABLE game_context (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  snapshot_id text COLLATE "C" NOT NULL CHECK (snapshot_id <> '' AND snapshot_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  competition text COLLATE "C" NOT NULL CHECK (competition <> '' AND competition IS NFC NORMALIZED),
  venue_id text COLLATE "C" CHECK (venue_id <> '' AND venue_id IS NFC NORMALIZED),
  rule_id text COLLATE "C" CHECK (rule_id <> '' AND rule_id IS NFC NORMALIZED),
  classification_hash text COLLATE "C" CHECK (classification_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (dataset_id, snapshot_id, unit_id, revision),
  FOREIGN KEY (dataset_id, snapshot_id, unit_id, revision) REFERENCES snapshot_member (dataset_id, snapshot_id, unit_id, revision),
  FOREIGN KEY (dataset_id, unit_id, revision) REFERENCES game (dataset_id, unit_id, revision),
  CHECK (competition IN ('regular','preseason','postseason','allstar','other','unknown')),
  CHECK (venue_id IS NULL AND rule_id IS NULL)
);

CREATE TABLE team_line (
  dataset_id text COLLATE "C" NOT NULL CHECK (dataset_id <> '' AND dataset_id IS NFC NORMALIZED),
  unit_id text COLLATE "C" NOT NULL CHECK (unit_id <> '' AND unit_id IS NFC NORMALIZED),
  revision integer NOT NULL CHECK (revision > 0),
  side text COLLATE "C" NOT NULL CHECK (side IN ('away','home')),
  role text COLLATE "C" NOT NULL CHECK (role <> '' AND role IS NFC NORMALIZED),
  plate_appearances integer CHECK (plate_appearances >= 0),
  at_bats integer CHECK (at_bats >= 0),
  batters_faced integer CHECK (batters_faced >= 0),
  outs_recorded integer CHECK (outs_recorded >= 0),
  runs integer CHECK (runs >= 0),
  hits integer CHECK (hits >= 0),
  doubles integer CHECK (doubles >= 0),
  triples integer CHECK (triples >= 0),
  home_runs integer CHECK (home_runs >= 0),
  runs_batted_in integer CHECK (runs_batted_in >= 0),
  earned_runs integer CHECK (earned_runs >= 0),
  walks integer CHECK (walks >= 0),
  intentional_walks integer CHECK (intentional_walks >= 0),
  hit_by_pitch integer CHECK (hit_by_pitch >= 0),
  strikeouts integer CHECK (strikeouts >= 0),
  sacrifice_bunts integer CHECK (sacrifice_bunts >= 0),
  sacrifice_flies integer CHECK (sacrifice_flies >= 0),
  pitches integer CHECK (pitches >= 0),
  strikes integer CHECK (strikes >= 0),
  advances integer CHECK (advances >= 0),
  extra_bases_taken integer CHECK (extra_bases_taken >= 0),
  stolen_bases integer CHECK (stolen_bases >= 0),
  caught_stealing integer CHECK (caught_stealing >= 0),
  pickoffs integer CHECK (pickoffs >= 0),
  PRIMARY KEY (dataset_id, unit_id, revision, side, role),
  FOREIGN KEY (dataset_id, unit_id, revision, side) REFERENCES game_team (dataset_id, unit_id, revision, side),
  CHECK (role IN ('batting','pitching','running')),
  CHECK (num_nonnulls(plate_appearances, at_bats, batters_faced, outs_recorded, runs, hits, doubles, triples, home_runs, runs_batted_in, earned_runs, walks, intentional_walks, hit_by_pitch, strikeouts, sacrifice_bunts, sacrifice_flies, pitches, strikes, advances, extra_bases_taken, stolen_bases, caught_stealing, pickoffs) > 0)
);

-- Only the pointer is mutable. Children must arrive in the same transaction as their parent.
CREATE FUNCTION protect_history() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, analysis_v1 AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_ARGV[0] = 'unit' THEN
      PERFORM 1 FROM unit_revision WHERE dataset_id=NEW.dataset_id AND unit_id=NEW.unit_id
        AND revision=NEW.revision AND xmin=pg_current_xact_id()::text::xid;
    ELSIF TG_ARGV[0] = 'snapshot' THEN
      PERFORM 1 FROM snapshot WHERE dataset_id=NEW.dataset_id AND snapshot_id=NEW.snapshot_id
        AND xmin=pg_current_xact_id()::text::xid;
    ELSE
      PERFORM 1 FROM source_release WHERE dataset_id=NEW.dataset_id AND release_id=NEW.release_id
        AND xmin=pg_current_xact_id()::text::xid;
    END IF;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'sealed relation %', TG_TABLE_NAME;
END $$;

DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['dataset', 'source_release', 'source_file', 'unit_revision', 'snapshot', 'snapshot_member', 'evidence', 'validation', 'coverage', 'player', 'team', 'game', 'game_team', 'participant', 'roster_position', 'batting_line', 'pitching_line', 'running_line', 'game_context', 'team_line'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION protect_history()',rel);
  END LOOP;
  FOREACH rel IN ARRAY ARRAY['validation','game','game_team','participant','roster_position','batting_line','pitching_line','running_line','team_line'] LOOP
    EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION protect_history(''unit'')',rel);
  END LOOP;
  FOREACH rel IN ARRAY ARRAY['snapshot_member','coverage','game_context'] LOOP
    EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION protect_history(''snapshot'')',rel);
  END LOOP;
  FOREACH rel IN ARRAY ARRAY['source_file','evidence'] LOOP
    EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION protect_history(''release'')',rel);
  END LOOP;
END $$;

-- Unsupported relations retain their read shape without accepting facts.
CREATE VIEW field_evidence AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS relation_name,
  NULL::text COLLATE "C" AS row_hash,
  NULL::text COLLATE "C" AS field_name,
  NULL::text COLLATE "C" AS evidence_id,
  NULL::text COLLATE "C" AS value_kind,
  NULL::text COLLATE "C" AS reason_code
WHERE false;

CREATE VIEW identity_link AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS entity_kind,
  NULL::text COLLATE "C" AS entity_id,
  NULL::text COLLATE "C" AS canonical_id,
  NULL::text COLLATE "C" AS mapping_version,
  NULL::text COLLATE "C" AS evidence_id,
  NULL::double precision AS confidence
WHERE false;

CREATE VIEW player_context AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS player_id,
  NULL::text COLLATE "C" AS registered_stance,
  NULL::text COLLATE "C" AS throwing_hand,
  NULL::double precision AS height_cm,
  NULL::integer AS birth_year
WHERE false;

CREATE VIEW player_season AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS player_id,
  NULL::integer AS season,
  NULL::text COLLATE "C" AS team_id,
  NULL::text COLLATE "C" AS display_name,
  NULL::integer AS stint_order,
  NULL::date AS start_date,
  NULL::date AS end_date
WHERE false;

CREATE VIEW venue AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS venue_id,
  NULL::text COLLATE "C" AS display_name,
  NULL::text COLLATE "C" AS time_zone
WHERE false;

CREATE VIEW pitch_sample AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS selection_text,
  NULL::text COLLATE "C" AS population_kind,
  NULL::integer AS season,
  NULL::date AS date_from,
  NULL::date AS date_to,
  NULL::text COLLATE "C" AS source_game_id
WHERE false;

CREATE VIEW game_state AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS state_id,
  NULL::integer AS inning,
  NULL::text COLLATE "C" AS half,
  NULL::boolean AS half_active,
  NULL::integer AS balls,
  NULL::integer AS strikes,
  NULL::integer AS outs,
  NULL::integer AS base_mask,
  NULL::integer AS away_score,
  NULL::integer AS home_score,
  NULL::text COLLATE "C" AS batter_id,
  NULL::text COLLATE "C" AS pitcher_id,
  NULL::text COLLATE "C" AS active_away_pitcher_id,
  NULL::text COLLATE "C" AS active_home_pitcher_id,
  NULL::text COLLATE "C" AS active_pa_id,
  NULL::text COLLATE "C" AS pa_start_batter_id,
  NULL::text COLLATE "C" AS pa_start_pitcher_id,
  NULL::text COLLATE "C" AS walk_responsible_pitcher_id,
  NULL::text COLLATE "C" AS strikeout_responsible_batter_id,
  NULL::integer AS pa_actual_pitches
WHERE false;

CREATE VIEW occupied_base AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS state_id,
  NULL::integer AS base_no,
  NULL::text COLLATE "C" AS runner_id,
  NULL::text COLLATE "C" AS responsible_pitcher_id
WHERE false;

CREATE VIEW play AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS play_id,
  NULL::integer AS play_seq,
  NULL::text COLLATE "C" AS kind,
  NULL::boolean AS applied,
  NULL::integer AS inning,
  NULL::text COLLATE "C" AS half,
  NULL::text COLLATE "C" AS batting_side,
  NULL::text COLLATE "C" AS before_state_id,
  NULL::text COLLATE "C" AS after_state_id,
  NULL::integer AS runs_scored,
  NULL::date AS occurred_on,
  NULL::timestamptz AS occurred_at,
  NULL::text COLLATE "C" AS venue_key,
  NULL::text COLLATE "C" AS source_play_id
WHERE false;

CREATE VIEW play_event AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS event_id,
  NULL::integer AS event_seq,
  NULL::text COLLATE "C" AS kind,
  NULL::text COLLATE "C" AS play_id,
  NULL::integer AS relay_order,
  NULL::text COLLATE "C" AS source_event_id,
  NULL::text COLLATE "C" AS display_text
WHERE false;

CREATE VIEW substitution AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS event_id,
  NULL::text COLLATE "C" AS side,
  NULL::text COLLATE "C" AS role,
  NULL::text COLLATE "C" AS incoming_player_id,
  NULL::text COLLATE "C" AS outgoing_player_id,
  NULL::integer AS batting_order,
  NULL::text COLLATE "C" AS field_position
WHERE false;

CREATE VIEW plate_appearance AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS pa_id,
  NULL::integer AS pa_seq,
  NULL::text COLLATE "C" AS boundary,
  NULL::integer AS inning,
  NULL::text COLLATE "C" AS half,
  NULL::text COLLATE "C" AS batting_side,
  NULL::text COLLATE "C" AS start_event_id,
  NULL::text COLLATE "C" AS end_event_id,
  NULL::text COLLATE "C" AS start_play_id,
  NULL::text COLLATE "C" AS end_play_id,
  NULL::text COLLATE "C" AS start_state_id,
  NULL::text COLLATE "C" AS start_batter_id,
  NULL::text COLLATE "C" AS start_pitcher_id,
  NULL::text COLLATE "C" AS batter_id,
  NULL::text COLLATE "C" AS pitcher_id,
  NULL::text COLLATE "C" AS result,
  NULL::text COLLATE "C" AS batted_ball_type,
  NULL::boolean AS is_bunt,
  NULL::integer AS credited_rbi,
  NULL::boolean AS completed,
  NULL::text COLLATE "C" AS termination_reason,
  NULL::integer AS actual_pitch_count,
  NULL::boolean AS counts_as_pa,
  NULL::boolean AS counts_as_ab,
  NULL::boolean AS counts_as_bf,
  NULL::text COLLATE "C" AS last_pitch_id,
  NULL::text COLLATE "C" AS terminal_pitch_id
WHERE false;

CREATE VIEW pa_event AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS pa_id,
  NULL::integer AS event_no,
  NULL::text COLLATE "C" AS event_id,
  NULL::integer AS pitch_event_no,
  NULL::integer AS actual_pitch_no
WHERE false;

CREATE VIEW movement AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS movement_id,
  NULL::text COLLATE "C" AS play_id,
  NULL::text COLLATE "C" AS outcome,
  NULL::boolean AS derived,
  NULL::integer AS move_seq,
  NULL::text COLLATE "C" AS source_event_id,
  NULL::text COLLATE "C" AS event_id,
  NULL::text COLLATE "C" AS runner_id,
  NULL::integer AS from_base,
  NULL::integer AS to_base,
  NULL::text COLLATE "C" AS out_kind,
  NULL::boolean AS supersedes_third_out,
  NULL::text COLLATE "C" AS responsible_pitcher_id,
  NULL::text COLLATE "C" AS context_kind,
  NULL::text COLLATE "C" AS plate_result_event_id,
  NULL::text COLLATE "C" AS reason,
  NULL::text COLLATE "C" AS steal_ruling
WHERE false;

CREATE VIEW play_context AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS play_id,
  NULL::text COLLATE "C" AS venue_id
WHERE false;

CREATE VIEW pitch AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS pitch_id,
  NULL::integer AS pitch_seq,
  NULL::text COLLATE "C" AS event_id,
  NULL::text COLLATE "C" AS play_id,
  NULL::text COLLATE "C" AS pa_id,
  NULL::integer AS pitch_event_no,
  NULL::integer AS actual_pitch_no,
  NULL::text COLLATE "C" AS source_pitch_id,
  NULL::text COLLATE "C" AS source_game_id,
  NULL::text COLLATE "C" AS source_pa_id,
  NULL::date AS occurred_on,
  NULL::integer AS inning,
  NULL::text COLLATE "C" AS half,
  NULL::text COLLATE "C" AS batting_side,
  NULL::text COLLATE "C" AS batter_id,
  NULL::text COLLATE "C" AS pitcher_id,
  NULL::text COLLATE "C" AS before_state_id,
  NULL::text COLLATE "C" AS after_state_id,
  NULL::boolean AS actual,
  NULL::text COLLATE "C" AS pitch_call,
  NULL::text COLLATE "C" AS pitch_type_raw,
  NULL::double precision AS speed_kph,
  NULL::boolean AS ball,
  NULL::boolean AS strike,
  NULL::boolean AS called_strike,
  NULL::boolean AS swing,
  NULL::boolean AS whiff,
  NULL::boolean AS foul,
  NULL::boolean AS in_play,
  NULL::boolean AS csw
WHERE false;

CREATE VIEW measurement_profile AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS profile_id,
  NULL::text COLLATE "C" AS method,
  NULL::text COLLATE "C" AS x_axis,
  NULL::text COLLATE "C" AS y_axis,
  NULL::text COLLATE "C" AS z_axis,
  NULL::text COLLATE "C" AS origin,
  NULL::text COLLATE "C" AS length_unit,
  NULL::text COLLATE "C" AS velocity_unit,
  NULL::text COLLATE "C" AS acceleration_unit,
  NULL::text COLLATE "C" AS transform_version,
  NULL::text COLLATE "C" AS plate_reference,
  NULL::date AS valid_from,
  NULL::date AS valid_to
WHERE false;

CREATE VIEW tracking AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS tracking_id,
  NULL::text COLLATE "C" AS profile_id,
  NULL::text COLLATE "C" AS resolution,
  NULL::integer AS tracking_seq,
  NULL::text COLLATE "C" AS source_pitch_id,
  NULL::integer AS source_pitch_ordinal,
  NULL::text COLLATE "C" AS source_pa_id,
  NULL::text COLLATE "C" AS canonical_tracking_id,
  NULL::text COLLATE "C" AS exclusion_reason,
  NULL::timestamptz AS observed_at,
  NULL::integer AS inning,
  NULL::text COLLATE "C" AS half,
  NULL::text COLLATE "C" AS pitcher_id,
  NULL::text COLLATE "C" AS batter_id,
  NULL::text COLLATE "C" AS observed_stance,
  NULL::double precision AS x0,
  NULL::double precision AS y0,
  NULL::double precision AS z0,
  NULL::double precision AS vx0,
  NULL::double precision AS vy0,
  NULL::double precision AS vz0,
  NULL::double precision AS ax,
  NULL::double precision AS ay,
  NULL::double precision AS az,
  NULL::double precision AS cross_plate_x,
  NULL::double precision AS cross_plate_y,
  NULL::double precision AS cross_plate_z,
  NULL::double precision AS source_zone_top,
  NULL::double precision AS source_zone_bottom
WHERE false;

CREATE VIEW pitch_tracking AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS pitch_id,
  NULL::text COLLATE "C" AS tracking_id
WHERE false;

CREATE VIEW pitch_context AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS pitch_id,
  NULL::text COLLATE "C" AS pitch_type_id,
  NULL::text COLLATE "C" AS type_map_version,
  NULL::text COLLATE "C" AS zone_id,
  NULL::text COLLATE "C" AS resolved_stance,
  NULL::text COLLATE "C" AS pitcher_hand
WHERE false;

CREATE VIEW strike_zone AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::integer AS revision,
  NULL::text COLLATE "C" AS zone_id,
  NULL::text COLLATE "C" AS method,
  NULL::double precision AS top_ft,
  NULL::double precision AS bottom_ft,
  NULL::double precision AS half_width_ft,
  NULL::text COLLATE "C" AS rule_id,
  NULL::double precision AS height_cm
WHERE false;

CREATE VIEW pitch_type AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS pitch_type_id,
  NULL::text COLLATE "C" AS display_name,
  NULL::text COLLATE "C" AS mapping_version,
  NULL::text COLLATE "C" AS family
WHERE false;

CREATE VIEW rule_set AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS rule_id,
  NULL::integer AS season,
  NULL::text COLLATE "C" AS competition,
  NULL::text COLLATE "C" AS rule_version,
  NULL::text COLLATE "C" AS evidence_id,
  NULL::integer AS scheduled_innings,
  NULL::integer AS inning_limit,
  NULL::boolean AS allow_draw,
  NULL::boolean AS dh,
  NULL::integer AS automatic_runner_from,
  NULL::integer AS automatic_runner_base,
  NULL::date AS effective_from,
  NULL::date AS effective_to
WHERE false;

CREATE VIEW schedule_game AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS schedule_id,
  NULL::integer AS season,
  NULL::text COLLATE "C" AS competition,
  NULL::date AS official_date,
  NULL::text COLLATE "C" AS status,
  NULL::text COLLATE "C" AS evidence_id,
  NULL::text COLLATE "C" AS unit_id,
  NULL::text COLLATE "C" AS home_team_id,
  NULL::text COLLATE "C" AS away_team_id,
  NULL::integer AS doubleheader_no
WHERE false;

CREATE VIEW reference_set AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::text COLLATE "C" AS kind,
  NULL::integer AS season,
  NULL::text COLLATE "C" AS competition,
  NULL::text COLLATE "C" AS method_version,
  NULL::text COLLATE "C" AS source_hash,
  NULL::text COLLATE "C" AS evidence_id,
  NULL::date AS effective_from,
  NULL::date AS effective_to,
  NULL::timestamptz AS available_at
WHERE false;

CREATE VIEW batting_weight AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::double precision AS walk,
  NULL::double precision AS hit_by_pitch,
  NULL::double precision AS single,
  NULL::double precision AS double_hit,
  NULL::double precision AS triple_hit,
  NULL::double precision AS home_run,
  NULL::integer AS min_opportunities
WHERE false;

CREATE VIEW fip_weight AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::double precision AS home_run,
  NULL::double precision AS walk_or_hbp,
  NULL::double precision AS strikeout
WHERE false;

CREATE VIEW zone_rule AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::text COLLATE "C" AS method,
  NULL::double precision AS half_width_ft,
  NULL::double precision AS top_ratio,
  NULL::double precision AS bottom_ratio
WHERE false;

CREATE VIEW trajectory_rule AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::text COLLATE "C" AS reference_pitch_type_id,
  NULL::double precision AS start_y_ft,
  NULL::double precision AS middle_y_ft,
  NULL::double precision AS comparison_y_ft
WHERE false;

CREATE VIEW calibration_rule AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::text COLLATE "C" AS anchor_venue_id,
  NULL::integer AS window_days,
  NULL::double precision AS half_life_days,
  NULL::integer AS min_cell_pitches,
  NULL::double precision AS max_cell_weight,
  NULL::integer AS min_games,
  NULL::integer AS min_pitchers
WHERE false;

CREATE VIEW calibration_venue AS SELECT
  NULL::text COLLATE "C" AS dataset_id,
  NULL::text COLLATE "C" AS snapshot_id,
  NULL::text COLLATE "C" AS ref_id,
  NULL::text COLLATE "C" AS venue_id
WHERE false;


