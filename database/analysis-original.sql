SET LOCAL search_path=analysis_v1,pg_catalog;
CREATE TABLE original_store.binding (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",release_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id),FOREIGN KEY(dataset_id,snapshot_id) REFERENCES history_store.binding,
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON original_store.binding
 FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
CREATE TRIGGER sealed BEFORE INSERT ON original_store.binding
 FOR EACH ROW EXECUTE FUNCTION protect_history('snapshot');

-- The wire revision anchors each unit to its current source. Height observations
-- belong to a source bundle, which may be shared by multiple game editions.
CREATE VIEW original_scope AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.revision=r.source_revision is_current,
        r.source_revision,r.document_hash,r.projection_hash,r.source_bundle_hash,r.batter_count,
        r.pitcher_count,r.detail_count
 FROM original_store.original_scope r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW official_batter_line AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.revision=r.source_revision is_current,
        r.source_revision,r.record_index,r.player_id,r.side,r.plate_appearances,
        r.at_bats,r.runs,r.hits,r.doubles,r.triples,
        r.home_runs,r.runs_batted_in,r.walks,r.intentional_walks,r.hit_by_pitch,
        r.strikeouts,r.sacrifice_bunts,r.sacrifice_flies
 FROM original_store.official_batter_line r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW official_pitcher_line AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.revision=r.source_revision is_current,
        r.source_revision,r.record_index,r.player_id,r.side,r.batters_faced,
        r.outs_recorded,r.hits,r.runs,r.earned_runs,r.walks,
        r.intentional_walks,r.hit_by_pitch,r.strikeouts,r.pitches,r.strikes
 FROM original_store.official_pitcher_line r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW relay_detail AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,r.revision=r.source_revision is_current,
        r.source_revision,r.event_seq,r.event_id,r.kind,r.inning,
        r.half,r.administrative_code,r.review_decision,r.reviewed_event_id,r.observed_balls,
        r.observed_strikes,r.observed_outs,r.observed_base1,r.observed_base2,r.observed_base3,
        r.observed_away_score,r.observed_home_score
 FROM original_store.relay_detail r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW height_bundle AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,
        r.source_bundle_hash,r.extraction_version,r.season,r.dataset_hash,r.observation_count
 FROM original_store.height_bundle r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);

CREATE VIEW height_observation AS
 SELECT b.dataset_id,b.snapshot_id,b.release_id,r.unit_id,
        r.source_bundle_hash,r.extraction_version,r.observation_sequence,r.player_id,r.height_cm,
        r.raw_height,r.endpoint,r.source_path
 FROM original_store.height_observation r JOIN original_store.binding b
 ON (r.dataset_id,r.batch)=(b.dataset_id,b.release_id);
