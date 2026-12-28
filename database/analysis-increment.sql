SET LOCAL search_path=analysis_v1,pg_catalog;
CREATE SCHEMA increment_store;
REVOKE ALL ON SCHEMA increment_store FROM PUBLIC;
-- Only inherited units need overrides. Flatten the reference at publication
-- so a read never walks a chain of earlier snapshots.
CREATE TABLE increment_store.route (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",unit_id text COLLATE "C",
 pitch_batch text COLLATE "C" NOT NULL,history_batch text COLLATE "C" NOT NULL,
 original_batch text COLLATE "C" NOT NULL,raw_batch text COLLATE "C" NOT NULL,
 archive_batch text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id,unit_id),
 FOREIGN KEY(dataset_id,snapshot_id,unit_id) REFERENCES snapshot_member,
 FOREIGN KEY(dataset_id,pitch_batch) REFERENCES source_release,
 FOREIGN KEY(dataset_id,history_batch) REFERENCES source_release,
 FOREIGN KEY(dataset_id,original_batch) REFERENCES source_release,
 FOREIGN KEY(dataset_id,raw_batch) REFERENCES source_release,
 FOREIGN KEY(dataset_id,archive_batch) REFERENCES source_release
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON increment_store.route
 FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
CREATE TRIGGER sealed BEFORE INSERT ON increment_store.route
 FOR EACH ROW EXECUTE FUNCTION protect_history('snapshot');
CREATE OR REPLACE VIEW pitch_store.context AS
SELECT s.dataset_id,s.snapshot_id,m.unit_id,m.revision,b.source_revision,coalesce(i.pitch_batch,s.batch) AS batch
FROM pitch_store.scope s
JOIN snapshot_member m USING(dataset_id,snapshot_id)
JOIN pitch_store.binding b USING(dataset_id,unit_id,revision)
LEFT JOIN increment_store.route i USING(dataset_id,snapshot_id,unit_id);
CREATE VIEW increment_store.batches AS
 SELECT m.dataset_id,m.snapshot_id,m.unit_id,
 coalesce(i.pitch_batch,p.batch) pitch_batch,coalesce(i.history_batch,h.release_id) history_batch,
 coalesce(i.original_batch,o.release_id) original_batch,coalesce(i.raw_batch,r.release_id) raw_batch,
 coalesce(i.archive_batch,a.release_id) archive_batch
 FROM snapshot_member m JOIN pitch_store.scope p USING(dataset_id,snapshot_id)
 JOIN history_store.binding h USING(dataset_id,snapshot_id)
 JOIN original_store.binding o USING(dataset_id,snapshot_id)
 JOIN raw_store.binding r USING(dataset_id,snapshot_id)
 JOIN archive_store.binding a USING(dataset_id,snapshot_id)
 LEFT JOIN increment_store.route i USING(dataset_id,snapshot_id,unit_id);

