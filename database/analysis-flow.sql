-- Install inside the writer transaction after the first verified transfer.
-- Only the public views expose internal revisions. The partitions retain
-- the version of the supplied facts and the accompanying source identity.
CREATE SCHEMA flow_store;
REVOKE ALL ON SCHEMA flow_store FROM PUBLIC;
CREATE TABLE flow_store.binding (
  dataset_id text COLLATE "C" NOT NULL,
  unit_id text COLLATE "C" NOT NULL,
  revision integer NOT NULL,
  base_revision integer NOT NULL,
  source_revision integer NOT NULL,
  batch text COLLATE "C" NOT NULL,
  detail_hash text NOT NULL,
  PRIMARY KEY (dataset_id, unit_id, revision),
  UNIQUE (dataset_id, unit_id, base_revision, detail_hash),
  UNIQUE (dataset_id, unit_id, source_revision, batch),
  FOREIGN KEY (dataset_id,unit_id,revision) REFERENCES analysis_v1.unit_revision,
  FOREIGN KEY (dataset_id,unit_id,base_revision) REFERENCES analysis_v1.unit_revision,
  FOREIGN KEY (dataset_id,batch) REFERENCES analysis_v1.source_release
);
CREATE TRIGGER sealed BEFORE INSERT ON flow_store.binding FOR EACH ROW
  EXECUTE FUNCTION analysis_v1.protect_history('unit');
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON flow_store.binding
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

ALTER TABLE analysis_v1.game DROP CONSTRAINT game_final_state_id_check1;

CREATE TABLE flow_store.game_state (
  LIKE analysis_v1.game_state,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.game_state
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.game_state AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.state_id, r.inning, r.half, r.half_active, r.balls, r.strikes, r.outs, r.base_mask, r.away_score, r.home_score, r.batter_id, r.pitcher_id, r.active_away_pitcher_id, r.active_home_pitcher_id, r.active_pa_id, r.pa_start_batter_id, r.pa_start_pitcher_id, r.walk_responsible_pitcher_id, r.strikeout_responsible_batter_id, r.pa_actual_pitches
  FROM flow_store.game_state r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.occupied_base (
  LIKE analysis_v1.occupied_base,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.occupied_base
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.occupied_base AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.state_id, r.base_no, r.runner_id, r.responsible_pitcher_id
  FROM flow_store.occupied_base r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.play (
  LIKE analysis_v1.play,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.play
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.play AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.play_id, r.play_seq, r.kind, r.applied, r.inning, r.half, r.batting_side, r.before_state_id, r.after_state_id, r.runs_scored, r.occurred_on, r.occurred_at, r.venue_key, r.source_play_id
  FROM flow_store.play r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.play_event (
  LIKE analysis_v1.play_event,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.play_event
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.play_event AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.event_id, r.event_seq, r.kind, r.play_id, r.relay_order, r.source_event_id, r.display_text
  FROM flow_store.play_event r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.substitution (
  LIKE analysis_v1.substitution,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.substitution
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.substitution AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.event_id, r.side, r.role, r.incoming_player_id, r.outgoing_player_id, r.batting_order, r.field_position
  FROM flow_store.substitution r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.plate_appearance (
  LIKE analysis_v1.plate_appearance,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.plate_appearance
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.plate_appearance AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.pa_id, r.pa_seq, r.boundary, r.inning, r.half, r.batting_side, r.start_event_id, r.end_event_id, r.start_play_id, r.end_play_id, r.start_state_id, r.start_batter_id, r.start_pitcher_id, r.batter_id, r.pitcher_id, r.result, r.batted_ball_type, r.is_bunt, r.credited_rbi, r.completed, r.termination_reason, r.actual_pitch_count, r.counts_as_pa, r.counts_as_ab, r.counts_as_bf, r.last_pitch_id, r.terminal_pitch_id
  FROM flow_store.plate_appearance r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.pa_event (
  LIKE analysis_v1.pa_event,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.pa_event
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.pa_event AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.pa_id, r.event_no, r.event_id, r.pitch_event_no, r.actual_pitch_no
  FROM flow_store.pa_event r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE TABLE flow_store.movement (
  LIKE analysis_v1.movement,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON flow_store.movement
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE OR REPLACE VIEW analysis_v1.movement AS
  SELECT r.dataset_id, r.unit_id, b.revision,
         r.movement_id, r.play_id, r.outcome, r.derived, r.move_seq, r.source_event_id, r.event_id, r.runner_id, r.from_base, r.to_base, r.out_kind, r.supersedes_third_out, r.responsible_pitcher_id, r.context_kind, r.plate_result_event_id, r.reason, r.steal_ruling
  FROM flow_store.movement r
  JOIN flow_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
    = (b.dataset_id,b.unit_id,b.source_revision,b.batch);
