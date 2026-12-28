SET LOCAL search_path=analysis_v1,pg_catalog;
CREATE TABLE history_store.binding (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",release_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id),FOREIGN KEY(dataset_id,snapshot_id) REFERENCES snapshot,
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release
);
CREATE TABLE history_store.link (
 dataset_id text COLLATE "C",snapshot_id text COLLATE "C",unit_id text COLLATE "C",source_revision integer,
 facts_dataset_id text COLLATE "C" NOT NULL,facts_snapshot_id text COLLATE "C" NOT NULL,facts_revision integer NOT NULL,
 PRIMARY KEY(dataset_id,snapshot_id,unit_id,source_revision),
 FOREIGN KEY(dataset_id,snapshot_id) REFERENCES history_store.binding,
 FOREIGN KEY(facts_dataset_id,facts_snapshot_id,unit_id,facts_revision) REFERENCES snapshot_member(dataset_id,snapshot_id,unit_id,revision)
);
CREATE VIEW game_history AS
 SELECT l.*,v.revision=v.source_revision AS is_current,v.parent_revision,v.base_document_hash,v.document_hash,
 v.projection_hash,v.source_bundle_hash,v.provider,v.source_game_id,v.schema_version,v.projection_version,
 v.collected_at_text,v.created_at::timestamptz created_at,v.sealed_at::timestamptz sealed_at,v.relay_count,b.release_id
 FROM history_store.link l JOIN history_store.binding b USING(dataset_id,snapshot_id)
 JOIN history_store.game_version v ON (v.dataset_id,v.batch,v.unit_id,v.source_revision)=(l.dataset_id,b.release_id,l.unit_id,l.source_revision);

CREATE VIEW replay_event AS
 SELECT l.*,r.event_seq,r.event_id,r.kind,r.play_seq,r.relay_order,r.identity_kind,r.source_event_id,
 r.source_endpoint,r.source_block_index,r.source_event_index,r.relay_text,b.release_id
 FROM history_store.link l JOIN history_store.binding b USING(dataset_id,snapshot_id)
 JOIN history_store.relay_source r ON (r.dataset_id,r.batch,r.unit_id,r.source_revision)=(l.dataset_id,b.release_id,l.unit_id,l.source_revision);

CREATE TABLE history_store.correction_edition (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 season integer NOT NULL,
 revision integer NOT NULL,
 source_bundle_hash text CHECK(source_bundle_hash ~ '^[a-f0-9]{64}$') NOT NULL,
 source_page_count integer NOT NULL,
 notice_count integer NOT NULL,
 sealed_at text COLLATE "C" NOT NULL,
 is_current boolean NOT NULL,
 PRIMARY KEY(dataset_id,release_id,season,revision),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release
);
CREATE VIEW correction_edition AS SELECT b.snapshot_id,r.* FROM history_store.correction_edition r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_notice (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 season integer NOT NULL,
 revision integer NOT NULL,
 notice_sequence integer NOT NULL,
 notice_id text COLLATE "C" NOT NULL,
 notice_hash text CHECK(notice_hash ~ '^[a-f0-9]{64}$') NOT NULL,
 source_page_sequence integer NOT NULL,
 source_row_index integer NOT NULL,
 series_id integer NOT NULL,
 series_name text COLLATE "C" NOT NULL,
 record_number integer NOT NULL,
 game_date date NOT NULL,
 weekday_text text COLLATE "C" NOT NULL,
 away_team_name text COLLATE "C" NOT NULL,
 home_team_name text COLLATE "C" NOT NULL,
 doubleheader_number integer,
 venue_name text COLLATE "C" NOT NULL,
 inning integer NOT NULL,
 half text COLLATE "C" NOT NULL,
 batting_order integer NOT NULL,
 decision_before text COLLATE "C" NOT NULL,
 decision_after text COLLATE "C" NOT NULL,
 before_record_text text COLLATE "C" NOT NULL,
 after_record_text text COLLATE "C" NOT NULL,
 content_text text COLLATE "C" NOT NULL,
 correction_date_text text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,release_id,season,revision,notice_sequence),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,season,revision) REFERENCES history_store.correction_edition,
 UNIQUE(dataset_id,release_id,season,revision,notice_sequence,notice_id)
);
CREATE VIEW correction_notice AS SELECT b.snapshot_id,r.* FROM history_store.correction_notice r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_participant (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 season integer NOT NULL,
 revision integer NOT NULL,
 notice_sequence integer NOT NULL,
 participant_index integer NOT NULL,
 raw_team_name text COLLATE "C",
 raw_player_name text COLLATE "C" NOT NULL,
 role text COLLATE "C" NOT NULL,
 parenthesized boolean NOT NULL,
 PRIMARY KEY(dataset_id,release_id,season,revision,notice_sequence,participant_index),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,season,revision,notice_sequence) REFERENCES history_store.correction_notice
);
CREATE VIEW correction_participant AS SELECT b.snapshot_id,r.* FROM history_store.correction_participant r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_stat (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 season integer NOT NULL,
 revision integer NOT NULL,
 notice_sequence integer NOT NULL,
 stat_index integer NOT NULL,
 participant_index integer,
 raw_stat_name text COLLATE "C" NOT NULL,
 stat_code text COLLATE "C" NOT NULL,
 scope text COLLATE "C" NOT NULL,
 before_value integer NOT NULL,
 after_value integer NOT NULL,
 support_kind text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,release_id,season,revision,notice_sequence,stat_index),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,season,revision,notice_sequence) REFERENCES history_store.correction_notice,
 FOREIGN KEY(dataset_id,release_id,season,revision,notice_sequence,participant_index) REFERENCES history_store.correction_participant
);
CREATE VIEW correction_stat AS SELECT b.snapshot_id,r.* FROM history_store.correction_stat r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_assessment (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 notice_id text COLLATE "C" NOT NULL,
 season integer NOT NULL,
 source_revision integer NOT NULL,
 notice_sequence integer NOT NULL,
 case_version integer NOT NULL,
 status text COLLATE "C" NOT NULL,
 game_id text COLLATE "C",
 game_revision integer,
 document_hash text CHECK(document_hash ~ '^[a-f0-9]{64}$'),
 event_id text COLLATE "C",
 batter_player_id text COLLATE "C",
 pitcher_player_id text COLLATE "C",
 reason_code text COLLATE "C" NOT NULL,
 reason_message text COLLATE "C" NOT NULL,
 proposal_hash text CHECK(proposal_hash ~ '^[a-f0-9]{64}$'),
 approved_document_hash text CHECK(approved_document_hash ~ '^[a-f0-9]{64}$'),
 applied_revision integer,
 assessed_at text COLLATE "C" NOT NULL,
 publication integer NOT NULL,
 active boolean NOT NULL,
 legacy_publication_started_at text COLLATE "C",
 decision_sequence integer NOT NULL,
 checked_decision_sequence integer,
 checked_matchup_generation integer,
 effective_status text COLLATE "C",
 assessment_current boolean,
 PRIMARY KEY(dataset_id,release_id,notice_id),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,season,source_revision,notice_sequence,notice_id) REFERENCES history_store.correction_notice(dataset_id,release_id,season,revision,notice_sequence,notice_id)
);
CREATE VIEW correction_assessment AS SELECT b.snapshot_id,r.* FROM history_store.correction_assessment r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_candidate (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 notice_id text COLLATE "C" NOT NULL,
 case_version integer NOT NULL,
 candidate_id text COLLATE "C" NOT NULL,
 candidate_order integer NOT NULL,
 game_id text COLLATE "C" NOT NULL,
 game_revision integer NOT NULL,
 document_hash text CHECK(document_hash ~ '^[a-f0-9]{64}$') NOT NULL,
 event_id text COLLATE "C",
 batter_player_id text COLLATE "C",
 pitcher_player_id text COLLATE "C",
 label text COLLATE "C" NOT NULL,
 confidence_reason text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,release_id,notice_id,case_version,candidate_id),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,notice_id) REFERENCES history_store.correction_assessment
);
CREATE VIEW correction_candidate AS SELECT b.snapshot_id,r.* FROM history_store.correction_candidate r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_action (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 notice_id text COLLATE "C" NOT NULL,
 action_sequence integer NOT NULL,
 case_version integer NOT NULL,
 action_kind text COLLATE "C" NOT NULL,
 candidate_id text COLLATE "C",
 reason text COLLATE "C",
 proposal_hash text CHECK(proposal_hash ~ '^[a-f0-9]{64}$'),
 document_hash text CHECK(document_hash ~ '^[a-f0-9]{64}$'),
 applied_revision integer,
 created_at text COLLATE "C" NOT NULL,
 notice_publication integer,
 target_decision_sequence integer,
 target_game_id text COLLATE "C",
 target_game_revision integer,
 target_document_hash text CHECK(target_document_hash ~ '^[a-f0-9]{64}$'),
 target_event_id text COLLATE "C",
 verified_matchup_generation integer,
 applied_game_id text COLLATE "C",
 PRIMARY KEY(dataset_id,release_id,notice_id,action_sequence),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,notice_id) REFERENCES history_store.correction_assessment,
 CHECK((applied_revision IS NULL)=(applied_game_id IS NULL))
);
CREATE VIEW correction_action AS SELECT b.snapshot_id,r.* FROM history_store.correction_action r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_target (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 notice_id text COLLATE "C" NOT NULL,
 action_sequence integer NOT NULL,
 publication integer NOT NULL,
 decision_sequence integer NOT NULL,
 game_id text COLLATE "C" NOT NULL,
 base_revision integer NOT NULL,
 base_document_hash text CHECK(base_document_hash ~ '^[a-f0-9]{64}$') NOT NULL,
 event_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,release_id,notice_id,action_sequence),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release,
 FOREIGN KEY(dataset_id,release_id,notice_id,action_sequence) REFERENCES history_store.correction_action
);
CREATE VIEW correction_target AS SELECT b.snapshot_id,r.* FROM history_store.correction_target r
 JOIN history_store.binding b USING(dataset_id,release_id);

CREATE TABLE history_store.correction_unverified (
 dataset_id text COLLATE "C", release_id text COLLATE "C",
 game_id text COLLATE "C" NOT NULL,
 base_revision integer NOT NULL,
 PRIMARY KEY(dataset_id,release_id,game_id,base_revision),
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release
);
CREATE VIEW correction_unverified AS SELECT b.snapshot_id,r.* FROM history_store.correction_unverified r
 JOIN history_store.binding b USING(dataset_id,release_id);

DO $$
DECLARE t text;
BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='history_store' AND tablename NOT IN ('origin','game_version','relay_source') LOOP
  EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON history_store.%I FOR EACH STATEMENT EXECUTE FUNCTION protect_history()',t);
  EXECUTE format('CREATE TRIGGER sealed BEFORE INSERT ON history_store.%I FOR EACH ROW EXECUTE FUNCTION protect_history(%L)',t,CASE WHEN t IN ('binding','link') THEN 'snapshot' ELSE 'release' END);
 END LOOP;
END $$;
