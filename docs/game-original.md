# 공식 기록과 신장 관측·중계 사건 원본 · game-original/1

[경기 이력](game-history.md)을 게시한 자료 집합에 원본 대조 자료를 추가한다. 주 자료 집합의 분석용 기록, 신장 채택값, 경기 상태, 원천 판본과 재생 순서를 유지한다. 미제공 수치와 실제 0을 구분한다. 원본과 전송 파일은 로컬에서만 보관한다.

## 실행

[기본 설정](analysis-db.md)으로 전용 DB에 연결한다. 두 명령의 마지막 인자는 기존 경기 이력 스냅샷 ID로 고정한다.

```powershell
$dir = 'D:/private/game-original'
$prior = '경기 이력 스냅샷 ID'
corepack pnpm analysis:original import $dir $prior
corepack pnpm analysis:original verify $dir $prior
```

[전송 규격](../src/original-stage.ts)에 따라 manifest.json에 일곱 JSONL 파일의 역할·순서·행 수·SHA-256을 기록한다. 모든 행은 dataset_id, unit_id, 현재 원천 revision으로 시작한다. origin은 현재 문서와 투영의 지문, 신장 묶음 수를 포함한다. [수입기](../src/original-publish.ts)는 판본·명단·재생 사건·신장 채택 근거를 대조한다. 준비 테이블은 재시도 시 원본 지문을 다시 검증한다. 스냅샷과 이력 연결, 자료 게시, 현재 포인터 전환은 하나의 트랜잭션이다.

## 조회

[조회 관계](../database/analysis-original.sql)는 dataset_id와 snapshot_id를 먼저 고정한다. 새 스냅샷에서도 game_history의 facts_dataset_id, unit_id, facts_revision으로 해당 판본의 계산 결과를 조회할 수 있다.

- original_scope는 unit_id와 source_revision별 문서·투영·묶음 지문과 원본 행 수를 보존한다. is_current로 현재 경기만 선택한다.
- official_batter_line과 official_pitcher_line의 키는 경기와 원천 판본, record_index다. 선수·팀별 집계에 직접 더하지 않는다. 공식 집계와 계산값의 차이를 검토할 때 사용한다.
- height_bundle과 height_observation은 unit_id, source_bundle_hash, extraction_version으로 연결한다. 관측 키에는 observation_sequence를 더한다. 명단에 없는 관측과 해석할 수 없는 raw_height도 보존한다. 같은 원문 묶음을 여러 판본이 공유할 수 있다.
- relay_detail은 같은 경기·원천 판본·event_seq·event_id의 replay_event에 연결한다. 관리 코드와 판독 결과, 원천이 보고한 카운트·주자·점수는 관측 증거로 사용한다. 판독 결과가 비어 있으면 미상으로 남긴다.

현재 경기의 공식 자책점과 분석용 기록을 대조하는 예다.

```sql
SELECT o.unit_id,o.source_revision,o.record_index,o.side,o.player_id,
       o.earned_runs AS official_er,p.earned_runs AS analysis_er
FROM analysis_v1.official_pitcher_line o
JOIN analysis_v1.game_history h USING(dataset_id,snapshot_id,unit_id,source_revision)
LEFT JOIN analysis_v1.pitching_line p
  ON (p.dataset_id,p.unit_id,p.revision,p.side,p.player_id)=
     (h.facts_dataset_id,h.unit_id,h.facts_revision,o.side,o.player_id)
WHERE o.dataset_id=$1 AND o.snapshot_id=$2 AND o.is_current
  AND p.earned_runs IS DISTINCT FROM o.earned_runs;
```

같은 시즌의 다른 경기에서 신장을 채택한 경우에는 height_choice의 evidence_game_id, evidence_bundle_hash, evidence_extraction_version, evidence_sequence로 관측을 찾는다. 별도 공식 프로필로 보완한 신장은 height_choice의 공식 근거를 사용한다.
