-- The importer installs typed partitions and read views in the same transaction.
-- A source file slice is identified by release + unit + role. Its hash is over
-- the exact JSONL lines in primary-key order, including each final newline.
CREATE FUNCTION audit_store.key_hash(VARIADIC parts text[]) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT encode(sha256(convert_to(array_to_json(parts)::text,'UTF8')),'hex')
$$;

-- Keep the earlier player projection intact for pre-audit snapshots.
DO $$ BEGIN
 EXECUTE 'CREATE VIEW audit_store.previous_player AS ' || pg_get_viewdef('analysis_v1.player_context'::regclass);
END $$;

CREATE VIEW analysis_v1.player_origin AS
 SELECT m.dataset_id,m.snapshot_id,m.unit_id,m.revision,d.player_id,
 d.registered_stance,d.throwing_hand,d.height_cm,d.stance_basis,d.hand_basis,h.source_kind AS height_basis,
 audit_store.key_hash('player_context',m.dataset_id,m.snapshot_id,m.unit_id,m.revision::text,d.player_id) row_hash,
 d.evidence_id decision_evidence,h.evidence_id height_evidence
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.player_decision d USING(dataset_id,unit_id,revision)
 LEFT JOIN analysis_v1.height_choice h USING(dataset_id,unit_id,revision,player_id);

CREATE OR REPLACE VIEW analysis_v1.player_context AS
 SELECT r.* FROM audit_store.previous_player r
 WHERE NOT EXISTS(SELECT 1 FROM audit_store.binding b
  WHERE (b.dataset_id,b.unit_id,b.revision)=(r.dataset_id,r.unit_id,r.revision))
 UNION ALL
 SELECT d.dataset_id,d.snapshot_id,d.unit_id,d.revision,d.player_id,d.registered_stance,d.throwing_hand,d.height_cm,
 coalesce(old.birth_year,p.birth_year)
 FROM analysis_v1.player_origin d
 LEFT JOIN audit_store.previous_player old USING(dataset_id,snapshot_id,unit_id,revision,player_id)
 LEFT JOIN identity_store.link l ON (l.dataset_id,l.snapshot_id,l.entity_kind,l.entity_id)=(d.dataset_id,d.snapshot_id,'player',d.player_id)
 LEFT JOIN identity_store.profile p ON (p.dataset_id,p.snapshot_id,p.player_id)=(l.dataset_id,l.snapshot_id,l.canonical_id);

CREATE OR REPLACE VIEW analysis_v1.field_evidence AS
 SELECT o.dataset_id,'player_context'::text COLLATE "C" relation_name,o.row_hash COLLATE "C" row_hash,
 x.field_name COLLATE "C" field_name,x.evidence_id COLLATE "C" evidence_id,
 (CASE WHEN x.basis IN ('official','official_profile') THEN 'official'
       WHEN x.basis IN ('not_observed','ambiguous') THEN 'missing'
       WHEN x.basis='same_season' THEN 'derived' ELSE 'observed' END) COLLATE "C" value_kind,
 x.basis COLLATE "C" reason_code
 FROM analysis_v1.player_origin o CROSS JOIN LATERAL (VALUES
  ('height_cm',coalesce(o.height_basis,'not_observed'),coalesce(o.height_evidence,o.decision_evidence)),
  ('registered_stance',o.stance_basis,o.decision_evidence),
  ('throwing_hand',o.hand_basis,o.decision_evidence)
 ) x(field_name,basis,evidence_id)
 UNION ALL
 SELECT t.dataset_id,'tracking',audit_store.key_hash('tracking',t.dataset_id,t.unit_id,t.revision::text,t.tracking_id),
 'resolution',t.evidence_id,'observed',coalesce(t.exclusion_reason,t.resolution_kind)
 FROM analysis_v1.tracking_origin t
 UNION ALL
 SELECT t.dataset_id,'pitch_tracking',audit_store.key_hash('pitch_tracking',t.dataset_id,t.unit_id,t.revision::text,t.pitch_event_id),
 'tracking_id',t.evidence_id,'observed',t.resolution_kind FROM analysis_v1.tracking_origin t WHERE t.resolution_kind='linked';
