# 원본 대조 확장 · game-raw/1

[판본별 종료 정보와 검증](game-archive.md)을 마친 주 스냅샷을 지정한다. 원본 자료와 개인 정보가 있는 전송 파일·DB 백업은 로컬에만 보관한다.

```powershell
$dir = 'D:/private/game-raw'
$prior = '판본별 종료 정보와 검증 단계의 주 스냅샷 ID'
corepack pnpm analysis:raw import $dir $prior
corepack pnpm analysis:raw verify $dir $prior
```

## 전송과 게시

manifest.json은 [21개 관계](../src/raw-stage.ts)의 이름, 행 수, 각 JSONL 파일의 SHA-256을 고정한다. origin은 raw_edition으로 조회한다. 각 행은 dataset_id와 해당 관계의 열을 스키마 순서대로 담는다. 값이 없으면 null을 쓰고 빈 관계도 0행 파일로 전달한다. 파일은 관계별 키 순서로 정렬한다. 문자열은 UTF-8 바이트 순서를 쓴다.

[검증기](../src/raw-publish.ts)는 타입을 적용한 DB 행을 다시 읽어 파일과 비교한다. 경기 이력과 사건 키, 일정 판본과 페이지, 채택된 일정·식별자·선수 보조자료를 대조한다. 게시가 완료되면 기존 경기와 분석 기준을 그대로 가리키는 새 주 스냅샷을 선택한다. 검증에 실패하면 기존 포인터를 유지한다. 준비 테이블은 재시도 시 재검증한다.

## 조회

모든 [조회 관계](../database/analysis-raw.sql)에 주 dataset_id와 snapshot_id를 지정한다.

- relay_observed_state는 일반 사건의 relay_observation과 관리·판독의 relay_detail을 합친다. 사건에 기록된 관측값이 없으면 그대로 비워 둔다. 분석에는 판본의 game_state와 movement를 사용한다.
- relay_batter_start, relay_plate_result, relay_runner_advance는 원천이 명시한 타자·투수·진루와 귀속 정보를 보존한다. 타자 도착 베이스의 미기재와 실제 아웃을 구분한다.
- name_observation은 entity_kind와 identity_key로 catalog_identity에 연결한다. catalog_entity는 제공자 카탈로그의 병합·잠정 상태를 나타낸다. 분석에서 채택한 식별자는 identity_link에 있다.
- schedule_edition의 dataset_hash로 schedule_page, schedule_entry, schedule_link를 연결한다. is_current는 추출 시점의 채택 여부다. 일정의 원래 ID와 별도로 연결한 ID, 날짜, 페이지 해시, 수집 시각을 구분한다. 원본 페이지의 본문은 포함하지 않는다.
- official_height_source와 official_hand_source는 해당 출처의 선수 정보, 원문 표기, URL, 확인일과 지문을 담는다. height_selection_source와 batting_profile_bundle은 원문 묶음 기준이다. 과거 학습 시점에 알려진 값으로 간주하지 않는다.
- catalog_competition, catalog_season, catalog_team_season, catalog_venue, tracking_profile_source는 제공자별 카탈로그다. 자료가 없는 구장이나 시즌은 생성하지 않는다.

다음 예시는 한 판본의 중계 원문과 관측값, 타자 도착 베이스를 사건 순서로 읽는다.

```sql
SELECT o.event_seq, o.kind, e.relay_text, o.observed_balls, o.observed_outs,
       p.batter_destination
FROM analysis_v1.relay_observed_state o
JOIN analysis_v1.replay_event e
  USING (dataset_id,snapshot_id,unit_id,source_revision,event_seq,event_id)
LEFT JOIN analysis_v1.relay_plate_result p
  USING (dataset_id,snapshot_id,unit_id,source_revision,event_seq,event_id)
WHERE o.dataset_id=$1 AND o.snapshot_id=$2 AND o.unit_id=$3 AND o.source_revision=$4
ORDER BY o.event_seq;
```
