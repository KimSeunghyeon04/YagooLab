SET LOCAL search_path=analysis_v1,pg_catalog;
CREATE TABLE raw_store.binding (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",release_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id),FOREIGN KEY(dataset_id,snapshot_id) REFERENCES archive_store.binding,
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON raw_store.binding
 FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
CREATE TRIGGER sealed BEFORE INSERT ON raw_store.binding
 FOR EACH ROW EXECUTE FUNCTION protect_history('snapshot');

CREATE VIEW raw_edition AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_revision,r.document_hash,r.projection_hash,r.source_bundle_hash,r.is_current
 FROM raw_store.origin r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW relay_observation AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_revision,r.event_seq,r.event_id,r.kind,r.inning,r.half,r.observed_balls,r.observed_strikes,r.observed_outs,r.observed_base1,r.observed_base2,r.observed_base3,r.observed_away_score,r.observed_home_score
 FROM raw_store.relay_observation r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW relay_batter_start AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_revision,r.event_seq,r.event_id,r.batter_id,r.pitcher_id
 FROM raw_store.relay_batter_start r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW relay_plate_result AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_revision,r.event_seq,r.event_id,r.plate_result,r.batter_id,r.pitcher_id,r.credited_rbi,r.outs_recorded,r.batter_destination,r.batted_ball_type,r.is_bunt
 FROM raw_store.relay_plate_result r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW relay_runner_advance AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_revision,r.event_seq,r.event_id,r.runner_id,r.from_base,r.to_base,r.runner_outcome,r.runner_out_kind,r.supersedes_third_out,r.responsible_pitcher_id,r.runner_context_kind,r.plate_result_event_id,r.runner_reason
 FROM raw_store.relay_runner_advance r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW name_observation AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.identity_key,r.entity_kind,r.observed_on,r.display_name,r.source_ref
 FROM raw_store.name_observation r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_entity AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.catalog_id,r.entity_kind,r.provisional,r.merged_into
 FROM raw_store.catalog_entity r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_identity AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.identity_key,r.entity_kind,r.provider,r.external_id,r.catalog_id,r.resolution_kind
 FROM raw_store.catalog_identity r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_competition AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.competition_id,r.display_name
 FROM raw_store.catalog_competition r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_season AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.competition_id,r.season
 FROM raw_store.catalog_season r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_team_season AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.competition_id,r.season,r.team_id
 FROM raw_store.catalog_team_season r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW catalog_venue AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.venue_id,r.display_name,r.valid_from,r.valid_to
 FROM raw_store.catalog_venue r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW tracking_profile_source AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.profile_id,r.provider,r.valid_from,r.valid_to,r.horizontal_unit,r.vertical_unit,r.velocity_unit,r.acceleration_unit,r.plate_reference,r.zone_formula_version,r.supports_zone
 FROM raw_store.tracking_profile_source r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW schedule_edition AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.dataset_hash,r.season,r.parser_version,r.sealed,r.is_current,r.regular_model_dataset_hash
 FROM raw_store.schedule_edition r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW schedule_page AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.dataset_hash,r.month,r.competition,r.day_of_month,r.source_url,r.content_hash,r.artifact_key,r.collected_at
 FROM raw_store.schedule_page r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW schedule_entry AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.dataset_hash,r.source_game_id,r.game_date,r.competition,r.page_hash,r.unit_id
 FROM raw_store.schedule_entry r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW schedule_link AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.dataset_hash,r.source_game_id,r.matched_source_game_id
 FROM raw_store.schedule_link r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW official_height_source AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.player_id,r.season,r.player_name,r.birth_date,r.height_cm,r.reported_value,r.reported_unit,r.source_url,r.source_player_id,r.checked_on,r.evidence_hash
 FROM raw_store.official_height_source r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW official_hand_source AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_bundle_hash,r.pitcher_id,r.pitcher_name,r.pitcher_hand,r.reported_hand,r.source_url,r.checked_on,r.evidence_hash
 FROM raw_store.official_hand_source r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW batting_profile_bundle AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_bundle_hash,r.season,r.dataset_hash,r.observation_count,r.sealed
 FROM raw_store.batting_profile_bundle r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW height_selection_source AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.source_bundle_hash,r.player_id,r.extraction_version,r.season,r.height_cm,r.source_kind,r.evidence_game_id,r.evidence_bundle_hash,r.evidence_extraction_version,r.evidence_sequence,r.official_season,r.official_player_id
 FROM raw_store.height_selection_source r JOIN raw_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

-- One observation per event, including rows with no observed fields.
CREATE VIEW relay_observed_state AS
 SELECT dataset_id,snapshot_id,unit_id,source_revision,event_seq,event_id,kind,inning,half,
 observed_balls,observed_strikes,observed_outs,observed_base1,observed_base2,observed_base3,observed_away_score,observed_home_score
 FROM relay_observation
 UNION ALL
 SELECT d.dataset_id,d.snapshot_id,d.unit_id,d.source_revision,d.event_seq,d.event_id,d.kind,d.inning,d.half,
 d.observed_balls,d.observed_strikes,d.observed_outs,d.observed_base1,d.observed_base2,d.observed_base3,d.observed_away_score,d.observed_home_score
 FROM relay_detail d JOIN raw_store.binding b USING(dataset_id,snapshot_id);
