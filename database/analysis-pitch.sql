-- Installed once, in the publication transaction, on a game-flow/1 DB.
CREATE SCHEMA pitch_store;
REVOKE ALL ON SCHEMA pitch_store FROM PUBLIC;

-- Physical pitch facts are pinned to a game revision. Height, stance, type
-- maps and the selected strike zones belong to a snapshot instead.
CREATE TABLE pitch_store.binding (
  dataset_id text COLLATE "C" NOT NULL,
  unit_id text COLLATE "C" NOT NULL,
  revision integer NOT NULL,
  base_revision integer NOT NULL,
  source_revision integer NOT NULL,
  batch text COLLATE "C" NOT NULL,
  detail_hash text NOT NULL,
  PRIMARY KEY (dataset_id, unit_id, revision),
  UNIQUE (dataset_id, unit_id, base_revision, detail_hash),
  FOREIGN KEY (dataset_id,unit_id,revision) REFERENCES analysis_v1.unit_revision,
  FOREIGN KEY (dataset_id,unit_id,base_revision) REFERENCES flow_store.binding,
  FOREIGN KEY (dataset_id,batch) REFERENCES analysis_v1.source_release
);
CREATE TABLE pitch_store.scope (
  dataset_id text COLLATE "C" NOT NULL,
  snapshot_id text COLLATE "C" NOT NULL,
  batch text COLLATE "C" NOT NULL,
  PRIMARY KEY (dataset_id,snapshot_id),
  FOREIGN KEY (dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot,
  FOREIGN KEY (dataset_id,batch) REFERENCES analysis_v1.source_release
);
CREATE TRIGGER sealed BEFORE INSERT ON pitch_store.binding FOR EACH ROW
  EXECUTE FUNCTION analysis_v1.protect_history('unit');
CREATE TRIGGER sealed BEFORE INSERT ON pitch_store.scope FOR EACH ROW
  EXECUTE FUNCTION analysis_v1.protect_history('snapshot');
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pitch_store.binding
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pitch_store.scope
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.pitch (
  LIKE analysis_v1.pitch,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.pitch
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.tracking (
  LIKE analysis_v1.tracking,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.tracking
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.pitch_tracking (
  LIKE analysis_v1.pitch_tracking,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.pitch_tracking
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.pitch_context (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  pitch_id text COLLATE "C",
  pitch_type_id text COLLATE "C",
  type_map_version text COLLATE "C",
  zone_id text COLLATE "C",
  resolved_stance text COLLATE "C",
  pitcher_hand text COLLATE "C",
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.pitch_context
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.strike_zone (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  zone_id text COLLATE "C",
  method text COLLATE "C",
  top_ft double precision,
  bottom_ft double precision,
  half_width_ft double precision,
  rule_id text COLLATE "C",
  height_cm double precision,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.strike_zone
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.player_context (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  player_id text COLLATE "C",
  registered_stance text COLLATE "C",
  throwing_hand text COLLATE "C",
  height_cm double precision,
  birth_year integer,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.player_context
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.pitch_type (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  pitch_type_id text COLLATE "C",
  display_name text COLLATE "C",
  mapping_version text COLLATE "C",
  family text COLLATE "C",
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.pitch_type
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.measurement_profile (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  profile_id text COLLATE "C",
  method text COLLATE "C",
  x_axis text COLLATE "C",
  y_axis text COLLATE "C",
  z_axis text COLLATE "C",
  origin text COLLATE "C",
  length_unit text COLLATE "C",
  velocity_unit text COLLATE "C",
  acceleration_unit text COLLATE "C",
  transform_version text COLLATE "C",
  plate_reference text COLLATE "C",
  valid_from date,
  valid_to date,
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.measurement_profile
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE TABLE pitch_store.pa_finish (
  dataset_id text COLLATE "C",
  unit_id text COLLATE "C",
  revision integer,
  pa_id text COLLATE "C",
  last_pitch_id text COLLATE "C",
  terminal_pitch_id text COLLATE "C",
  batch text COLLATE "C" NOT NULL
) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON pitch_store.pa_finish
  FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();

CREATE VIEW pitch_store.context AS
SELECT s.dataset_id,s.snapshot_id,m.unit_id,m.revision,b.source_revision,s.batch
FROM pitch_store.scope s
JOIN analysis_v1.snapshot_member m USING(dataset_id,snapshot_id)
JOIN pitch_store.binding b USING(dataset_id,unit_id,revision);

CREATE OR REPLACE VIEW analysis_v1.pitch AS
SELECT r.dataset_id, r.unit_id, b.revision, r.pitch_id, r.pitch_seq, r.event_id, r.play_id, r.pa_id, r.pitch_event_no, r.actual_pitch_no, r.source_pitch_id, r.source_game_id, r.source_pa_id, r.occurred_on, r.inning, r.half, r.batting_side, r.batter_id, r.pitcher_id, r.before_state_id, r.after_state_id, r.actual, r.pitch_call, r.pitch_type_raw, r.speed_kph, r.ball, r.strike, r.called_strike, r.swing, r.whiff, r.foul, r.in_play, r.csw
FROM pitch_store.pitch r
JOIN pitch_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.tracking AS
SELECT r.dataset_id, r.unit_id, b.revision, r.tracking_id, r.profile_id, r.resolution, r.tracking_seq, r.source_pitch_id, r.source_pitch_ordinal, r.source_pa_id, r.canonical_tracking_id, r.exclusion_reason, r.observed_at, r.inning, r.half, r.pitcher_id, r.batter_id, r.observed_stance, r.x0, r.y0, r.z0, r.vx0, r.vy0, r.vz0, r.ax, r.ay, r.az, r.cross_plate_x, r.cross_plate_y, r.cross_plate_z, r.source_zone_top, r.source_zone_bottom
FROM pitch_store.tracking r
JOIN pitch_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.pitch_tracking AS
SELECT r.dataset_id, r.unit_id, b.revision, r.pitch_id, r.tracking_id
FROM pitch_store.pitch_tracking r
JOIN pitch_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.pitch_context AS
SELECT r.dataset_id, b.snapshot_id, r.unit_id, b.revision, r.pitch_id, r.pitch_type_id, r.type_map_version, r.zone_id, r.resolved_stance, r.pitcher_hand
FROM pitch_store.pitch_context r
JOIN pitch_store.context b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.strike_zone AS
SELECT r.dataset_id, b.snapshot_id, r.unit_id, b.revision, r.zone_id, r.method, r.top_ft, r.bottom_ft, r.half_width_ft, r.rule_id, r.height_cm
FROM pitch_store.strike_zone r
JOIN pitch_store.context b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.player_context AS
SELECT r.dataset_id, b.snapshot_id, r.unit_id, b.revision, r.player_id, r.registered_stance, r.throwing_hand, r.height_cm, r.birth_year
FROM pitch_store.player_context r
JOIN pitch_store.context b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.pitch_type AS
SELECT DISTINCT r.dataset_id, b.snapshot_id, r.pitch_type_id, r.display_name, r.mapping_version, r.family
FROM pitch_store.pitch_type r
JOIN pitch_store.context b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.measurement_profile AS
SELECT DISTINCT r.dataset_id, r.profile_id, r.method, r.x_axis, r.y_axis, r.z_axis, r.origin, r.length_unit, r.velocity_unit, r.acceleration_unit, r.transform_version, r.plate_reference, r.valid_from, r.valid_to
FROM pitch_store.measurement_profile r
JOIN pitch_store.binding b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

-- A new revision shares the original immutable flow. Old snapshots have
-- no matching pitch binding and therefore retain their old PA references.
CREATE VIEW pitch_store.flow_revision AS
SELECT dataset_id,unit_id,revision,source_revision,batch FROM flow_store.binding
UNION ALL
SELECT p.dataset_id,p.unit_id,p.revision,f.source_revision,f.batch
FROM pitch_store.binding p
JOIN flow_store.binding f ON (f.dataset_id,f.unit_id,f.revision)
  = (p.dataset_id,p.unit_id,p.base_revision);

CREATE OR REPLACE VIEW analysis_v1.game_state AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.state_id, r.inning, r.half, r.half_active, r.balls, r.strikes, r.outs, r.base_mask, r.away_score, r.home_score, r.batter_id, r.pitcher_id, r.active_away_pitcher_id, r.active_home_pitcher_id, r.active_pa_id, r.pa_start_batter_id, r.pa_start_pitcher_id, r.walk_responsible_pitcher_id, r.strikeout_responsible_batter_id, r.pa_actual_pitches
FROM flow_store.game_state r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.occupied_base AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.state_id, r.base_no, r.runner_id, r.responsible_pitcher_id
FROM flow_store.occupied_base r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.play AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.play_id, r.play_seq, r.kind, r.applied, r.inning, r.half, r.batting_side, r.before_state_id, r.after_state_id, r.runs_scored, r.occurred_on, r.occurred_at, r.venue_key, r.source_play_id
FROM flow_store.play r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.play_event AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.event_id, r.event_seq, r.kind, r.play_id, r.relay_order, r.source_event_id, r.display_text
FROM flow_store.play_event r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.substitution AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.event_id, r.side, r.role, r.incoming_player_id, r.outgoing_player_id, r.batting_order, r.field_position
FROM flow_store.substitution r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.plate_appearance AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.pa_id, r.pa_seq, r.boundary, r.inning, r.half, r.batting_side, r.start_event_id, r.end_event_id, r.start_play_id, r.end_play_id, r.start_state_id, r.start_batter_id, r.start_pitcher_id, r.batter_id, r.pitcher_id, r.result, r.batted_ball_type, r.is_bunt, r.credited_rbi, r.completed, r.termination_reason, r.actual_pitch_count, r.counts_as_pa, r.counts_as_ab, r.counts_as_bf, z.last_pitch_id, z.terminal_pitch_id
FROM flow_store.plate_appearance r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch)
LEFT JOIN pitch_store.binding q ON (q.dataset_id,q.unit_id,q.revision)=(b.dataset_id,b.unit_id,b.revision)
LEFT JOIN pitch_store.pa_finish z ON (z.dataset_id,z.unit_id,z.revision,z.batch,z.pa_id)
  = (q.dataset_id,q.unit_id,q.source_revision,q.batch,r.pa_id);

CREATE OR REPLACE VIEW analysis_v1.pa_event AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.pa_id, r.event_no, r.event_id, r.pitch_event_no, r.actual_pitch_no
FROM flow_store.pa_event r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);

CREATE OR REPLACE VIEW analysis_v1.movement AS
SELECT r.dataset_id, r.unit_id, b.revision,
       r.movement_id, r.play_id, r.outcome, r.derived, r.move_seq, r.source_event_id, r.event_id, r.runner_id, r.from_base, r.to_base, r.out_kind, r.supersedes_third_out, r.responsible_pitcher_id, r.context_kind, r.plate_result_event_id, r.reason, r.steal_ruling
FROM flow_store.movement r
JOIN pitch_store.flow_revision b ON (r.dataset_id,r.unit_id,r.revision,r.batch)
  = (b.dataset_id,b.unit_id,b.source_revision,b.batch);
