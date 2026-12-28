# 경기 종료·규정·구장·일정 · game-calendar/1

[투구 판본](game-pitch.md)을 기준으로 경기 헤더를 보완하고 같은 스냅샷에 구장·규정·공식 일정을 고정한다. 수집기의 원자료와 연결 설정은 공개 저장소 밖에 보관한다.

선수·팀의 대표 ID와 구단 이력은 다음 [선수·팀 식별자와 소속 이력](game-identity.md)에서 연결한다.

## 실행

[기본 기록](analysis-db.md)의 DB 연결 변수를 사용한다. 작은 전송 자료라 파일을 직접 검증해 수입 트랜잭션의 임시 테이블에 올린다. 별도의 stage 명령은 없다.

```powershell
$dir = 'D:/private/game-calendar'
$prior = '투구 수입이 반환한 snapshot_id'
corepack pnpm analysis:calendar import $dir $prior
corepack pnpm analysis:calendar verify $dir $prior
```

두 명령 모두 최초의 기준 시점을 지정한다. 수입은 현재 시점과 기준이 일치할 때만 새 자료를 게시한다. 같은 입력을 재검증하거나 재수입해도 과거 시점으로 되돌리지 않는다. 원천 경기, 판본, 투영, 날짜, 대회 분류 중 하나라도 바뀌면 먼저 그 원천에 맞는 경기·흐름·투구 판본을 준비한다.

## 전송과 저장

UTF-8의 compact JSON에 LF 하나를 붙인다. [런타임 계약](../src/calendar.ts)이 필드와 결측 허용 범위를 정의한다. manifest.json은 contract_version, profile, dataset_id, provider_version, adapter_version, publication_policy, content_hash 순으로 헤더를 담고 release_id와 acquired_at을 덧붙인다. content_hash는 calendar.json 파일의 SHA-256, release_id는 헤더만 위 순서로 직렬화한 문자열의 SHA-256이다. acquired_at은 UTC다.

calendar.json의 다섯 배열은 다음 내용을 담는다.

- seasons에는 시즌별 분류 자료 지문과 정규시즌 모델에 사용하는 지문을 분리해 넣는다.
- games에는 기준 원천을 식별하는 키와 해시, 예정 시각, 종료 사유와 근거 종류, 분석용 정상 종료 여부, 구장과 규정 선택을 넣는다. 예정 시각은 밀리초까지 포함한 UTC다. 실제 시작·종료 시각을 추정하지 않는다.
- venues는 구장 ID와 표시명, 시간대를 제공한다. 같은 표시명이 시설의 동일성을 보장하지 않는다.
- rules는 확인한 시즌·대회·예정 이닝에 맞는 이닝 상한과 무승부 허용 여부를 제공한다. 지정타자나 자동 주자 등 확인되지 않은 정책은 비워 둔다.
- schedule에는 공식 행 키와 페이지 지문, 원천 경기 키, 날짜, 대회, 선택한 경기 ID를 기록한다. 연결된 경우 팀과 경기 상태는 동일 판본에서 읽는다. 연결할 경기가 없으면 unit_id는 null, 상태는 unknown이다. 일정 키로 경기 순서를 추측하지 않는다.

[스키마 확장](../database/analysis-calendar.sql)은 최초 게시와 같은 트랜잭션에 설치된다. game의 종료·예정 정보는 새 경기 판본으로 기록하고, 이전 투구·추적·플레이는 불변 행을 공유한다. 규정이나 구장 선택 등 시점별 자료는 game_context와 rule_set, venue, schedule_game에 저장한다. coverage의 schedule_game은 개별 경기의 일정 연결 여부다. 일정 모집단의 완전성은 unknown이고 전체 수집률을 계산할 근거가 되지 않는다.

## 조회

```sql
SELECT g.season, x.competition, count(*) AS games,
       count(*) FILTER (WHERE g.normal_end) AS normal_games,
       count(v.venue_id) AS known_venues, count(r.rule_id) AS supported_rules,
       count(a.schedule_id) AS matched_schedule
FROM analysis_v1.game_context x
JOIN analysis_v1.game g USING (dataset_id, unit_id, revision)
LEFT JOIN analysis_v1.venue v USING (dataset_id, snapshot_id, venue_id)
LEFT JOIN analysis_v1.rule_set r USING (dataset_id, snapshot_id, rule_id)
LEFT JOIN analysis_v1.schedule_game a USING (dataset_id, snapshot_id, unit_id)
WHERE x.dataset_id=$1 AND x.snapshot_id=$2
GROUP BY g.season,x.competition ORDER BY 1,2;
```
