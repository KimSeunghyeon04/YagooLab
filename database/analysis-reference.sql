CREATE SCHEMA reference_store;
REVOKE ALL ON SCHEMA reference_store FROM PUBLIC;

CREATE TABLE reference_store.reference_set (
 LIKE analysis_v1.reference_set,
 PRIMARY KEY(dataset_id,snapshot_id,ref_id),
 UNIQUE(dataset_id,snapshot_id,season,competition,kind),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES analysis_v1.snapshot,
 FOREIGN KEY(dataset_id,evidence_id) REFERENCES analysis_v1.evidence,
 CHECK (season IS NOT NULL AND competition IS NOT NULL AND method_version IS NOT NULL AND
        source_hash IS NOT NULL AND source_hash ~ '^[0-9a-f]{64}$' AND evidence_id IS NOT NULL AND
        kind IS NOT NULL AND kind IN ('batting_weight','fip_weight','zone_rule','trajectory_rule','calibration_rule'))
);

DO $$
DECLARE rel text; col text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['batting_weight','fip_weight','zone_rule','trajectory_rule','calibration_rule'] LOOP
   EXECUTE format('CREATE TABLE reference_store.%I (LIKE analysis_v1.%I,
     PRIMARY KEY(dataset_id,snapshot_id,ref_id),
     FOREIGN KEY(dataset_id,snapshot_id,ref_id) REFERENCES reference_store.reference_set)',rel,rel);
   FOR col IN SELECT column_name FROM information_schema.columns WHERE table_schema='reference_store' AND table_name=rel LOOP
     EXECUTE format('ALTER TABLE reference_store.%I ALTER COLUMN %I SET NOT NULL',rel,col);
   END LOOP;
 END LOOP;
END $$;

ALTER TABLE reference_store.batting_weight ADD CHECK (min_opportunities>0);
ALTER TABLE reference_store.zone_rule ADD CHECK (half_width_ft>0 AND top_ratio>bottom_ratio AND top_ratio<=1 AND bottom_ratio>0);
ALTER TABLE reference_store.trajectory_rule ADD CHECK (start_y_ft>comparison_y_ft AND comparison_y_ft>middle_y_ft AND middle_y_ft>=0);
ALTER TABLE reference_store.calibration_rule ADD CHECK (window_days>0 AND half_life_days>0 AND min_cell_pitches>0 AND max_cell_weight>0 AND min_games>0 AND min_pitchers>0);
CREATE TABLE reference_store.calibration_venue (
 LIKE analysis_v1.calibration_venue,
 PRIMARY KEY(dataset_id,snapshot_id,ref_id,venue_id),
 FOREIGN KEY(dataset_id,snapshot_id,ref_id) REFERENCES reference_store.calibration_rule,
 FOREIGN KEY(dataset_id,snapshot_id,venue_id) REFERENCES calendar_store.venue
);
ALTER TABLE reference_store.calibration_rule ADD FOREIGN KEY(dataset_id,snapshot_id,ref_id,anchor_venue_id)
 REFERENCES reference_store.calibration_venue DEFERRABLE INITIALLY DEFERRED;

DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['reference_set','batting_weight','fip_weight','zone_rule','trajectory_rule','calibration_rule','calibration_venue'] LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON reference_store.%I FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history()',rel);
   EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON reference_store.%I FOR EACH ROW EXECUTE FUNCTION analysis_v1.protect_history(''snapshot'')',rel);
   EXECUTE format('CREATE OR REPLACE VIEW analysis_v1.%I AS SELECT * FROM reference_store.%I',rel,rel);
 END LOOP;
END $$;
