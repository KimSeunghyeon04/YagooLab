-- Publication runs inside the same transaction as the new snapshot.
CREATE SCHEMA calendar_store;
REVOKE ALL ON SCHEMA calendar_store FROM PUBLIC;

CREATE TABLE calendar_store.venue (
 LIKE analysis_v1.venue,
 PRIMARY KEY(dataset_id,snapshot_id,venue_id),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot,
 CHECK (display_name IS NOT NULL AND display_name <> '')
);
CREATE TABLE calendar_store.rule_set (
 LIKE analysis_v1.rule_set,
 PRIMARY KEY(dataset_id,snapshot_id,rule_id),
 UNIQUE(dataset_id,snapshot_id,rule_id,competition),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot,
 FOREIGN KEY(dataset_id,evidence_id) REFERENCES analysis_v1.evidence,
 CHECK (season IS NOT NULL AND competition IS NOT NULL AND rule_version IS NOT NULL AND evidence_id IS NOT NULL),
 CHECK (scheduled_innings > 0 AND inning_limit >= scheduled_innings)
);
CREATE TABLE calendar_store.schedule_game (
 LIKE analysis_v1.schedule_game,
 PRIMARY KEY(dataset_id,snapshot_id,schedule_id),
 UNIQUE(dataset_id,snapshot_id,unit_id),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot,
 FOREIGN KEY(dataset_id,snapshot_id,unit_id) REFERENCES analysis_v1.snapshot_member,
 FOREIGN KEY(dataset_id,evidence_id) REFERENCES analysis_v1.evidence,
 FOREIGN KEY(dataset_id,home_team_id) REFERENCES analysis_v1.team,
 FOREIGN KEY(dataset_id,away_team_id) REFERENCES analysis_v1.team,
 CHECK (season IS NOT NULL AND competition IS NOT NULL AND official_date IS NOT NULL AND status IS NOT NULL AND evidence_id IS NOT NULL),
 CHECK (home_team_id <> away_team_id)
);
-- Preserve the model-specific season anchor separately from the classification hash.
CREATE TABLE calendar_store.season (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",season integer,
 classification_hash text COLLATE "C",model_scope_hash text COLLATE "C",
 PRIMARY KEY(dataset_id,snapshot_id,season),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot
);
CREATE TABLE calendar_store.ending (
 dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,
 basis text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,unit_id,revision),
 FOREIGN KEY(dataset_id,unit_id,revision) REFERENCES analysis_v1.unit_revision
);

DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['venue','rule_set','schedule_game','season','ending'] LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON calendar_store.%I FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history()',rel);
   EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON calendar_store.%I FOR EACH ROW EXECUTE FUNCTION analysis_v1.protect_history(%L)',rel,
    CASE WHEN rel='ending' THEN 'unit' ELSE 'snapshot' END);
 END LOOP;
END $$;
ALTER TABLE analysis_v1.game_context DROP CONSTRAINT game_context_check,
 ADD FOREIGN KEY(dataset_id,snapshot_id,venue_id) REFERENCES calendar_store.venue,
 ADD FOREIGN KEY(dataset_id,snapshot_id,rule_id,competition) REFERENCES calendar_store.rule_set(dataset_id,snapshot_id,rule_id,competition);

CREATE OR REPLACE VIEW analysis_v1.venue AS SELECT * FROM calendar_store.venue;
CREATE OR REPLACE VIEW analysis_v1.rule_set AS SELECT * FROM calendar_store.rule_set;
CREATE OR REPLACE VIEW analysis_v1.schedule_game AS SELECT * FROM calendar_store.schedule_game;
