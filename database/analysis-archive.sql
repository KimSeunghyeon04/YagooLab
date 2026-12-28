CREATE SCHEMA archive_store;
REVOKE ALL ON SCHEMA archive_store FROM PUBLIC;
CREATE TABLE archive_store.binding (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",release_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id),FOREIGN KEY(dataset_id,snapshot_id) REFERENCES original_store.binding,
 FOREIGN KEY(dataset_id,release_id) REFERENCES analysis_v1.source_release
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON archive_store.binding
 FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history();
CREATE TRIGGER sealed BEFORE INSERT ON archive_store.binding
 FOR EACH ROW EXECUTE FUNCTION analysis_v1.protect_history('snapshot');

-- The outer snapshot pins the adopted catalog. Game-specific facts use the
-- edition's own dataset and revision, even if multiple editions share a bundle.
CREATE VIEW analysis_v1.edition_context AS
 SELECT h.dataset_id,h.snapshot_id,h.unit_id,h.source_revision,h.is_current,
 h.facts_dataset_id,h.facts_snapshot_id,h.facts_revision,h.source_bundle_hash,
 g.season,g.official_date,g.status,g.scheduled_start,g.scheduled_innings,g.stadium_label,
 g.end_reason,g.normal_end,e.basis AS end_basis,
 live.competition,live.classification_hash,a.venue_id,a.rule_id,q.schedule_id,
 r.issue_count,r.warning_count,r.blocking_count,r.evidence_id AS run_evidence,
 'adopted_snapshot'::text AS supplement_basis,b.release_id
 FROM archive_store.binding b JOIN analysis_v1.game_history h USING(dataset_id,snapshot_id)
 JOIN analysis_v1.game_context live ON (live.dataset_id,live.snapshot_id,live.unit_id)=(h.dataset_id,h.snapshot_id,h.unit_id)
 JOIN analysis_v1.game_context a ON (a.dataset_id,a.snapshot_id,a.unit_id,a.revision)=
 (h.facts_dataset_id,h.facts_snapshot_id,h.unit_id,h.facts_revision)
 JOIN analysis_v1.game g ON (g.dataset_id,g.unit_id,g.revision)=(a.dataset_id,a.unit_id,a.revision)
 JOIN calendar_store.ending e ON (e.dataset_id,e.unit_id,e.revision)=(a.dataset_id,a.unit_id,a.revision)
 JOIN analysis_v1.source_run r ON (r.dataset_id,r.unit_id,r.revision,r.source_revision,r.source_document_hash,r.source_projection_hash,r.source_bundle_hash,r.projection_version)=
 (a.dataset_id,a.unit_id,a.revision,h.source_revision,h.document_hash,h.projection_hash,h.source_bundle_hash,h.projection_version)
 LEFT JOIN analysis_v1.schedule_game q ON (q.dataset_id,q.snapshot_id,q.unit_id)=(live.dataset_id,live.snapshot_id,live.unit_id);

CREATE VIEW analysis_v1.edition_reference AS
 SELECT e.dataset_id,e.snapshot_id,e.unit_id,e.source_revision,e.is_current,
 r.kind,r.ref_id,r.method_version,r.source_hash,r.evidence_id
 FROM analysis_v1.edition_context e JOIN analysis_v1.reference_set r
 USING(dataset_id,snapshot_id,season,competition);
