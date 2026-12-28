-- Optional observations without inferred pitch counts, substitutions or runner responsibility.
SET LOCAL search_path = analysis_v1, pg_catalog;
CREATE TABLE observed_play (
 dataset_id text COLLATE "C" NOT NULL, unit_id text COLLATE "C" NOT NULL, revision integer NOT NULL,
 play_number integer NOT NULL CHECK(play_number>0), source_row integer NOT NULL CHECK(source_row>0),
 played_on date NOT NULL, venue text NOT NULL, inning integer NOT NULL CHECK(inning>0), bottom boolean NOT NULL,
 batting_team text NOT NULL, fielding_team text NOT NULL, batter text NOT NULL, pitcher text NOT NULL, source_event text NOT NULL,
 away_score integer NOT NULL CHECK(away_score>=0), home_score integer NOT NULL CHECK(home_score>=0),
 runs integer NOT NULL CHECK(runs BETWEEN 0 AND 4),
 outs_before integer NOT NULL CHECK(outs_before BETWEEN 0 AND 2), outs_after integer NOT NULL CHECK(outs_after BETWEEN outs_before AND 3),
 first_before text, second_before text, third_before text, first_after text, second_after text, third_after text,
 pa_complete boolean NOT NULL, at_bat boolean NOT NULL, hit_bases integer NOT NULL CHECK(hit_bases BETWEEN 0 AND 4),
 walk boolean NOT NULL, strikeout boolean NOT NULL, hit_by_pitch boolean NOT NULL, sacrifice_fly boolean NOT NULL,
 errors integer NOT NULL CHECK(errors>=0), source_sequence text, pitch_count integer CHECK(pitch_count>=0), delivered_codes text,
 marker boolean NOT NULL, responsible_runner text, left_first text, left_second text, left_third text,
 PRIMARY KEY(dataset_id,unit_id,revision,play_number),
 FOREIGN KEY(dataset_id,unit_id,revision) REFERENCES game(dataset_id,unit_id,revision),
 CHECK (batting_team<>fielding_team AND (delivered_codes IS NULL OR length(delivered_codes)=pitch_count))
);
CREATE TRIGGER guard BEFORE UPDATE OR DELETE OR TRUNCATE ON observed_play FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
CREATE TRIGGER sealed BEFORE INSERT ON observed_play FOR EACH ROW EXECUTE FUNCTION protect_history('unit');
