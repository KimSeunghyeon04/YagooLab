# 공통 분석 DB · game-base/1

PostgreSQL 16, UTF-8, 별도 DB에서 기본 기록 묶음을 검사하고 봉인한다. 기존 예제 앱과 시즌 DB는 그대로 동작한다. 이 도구는 분석 앱의 조회 대상을 자동 전환하지 않는다.

[경기 흐름 확장](game-flow.md)을 적용하면 이 기본 스냅샷에서 타석·플레이·상태·주루·교체가 포함된 새 판본을 만들 수 있다.

[경기 판본과 정정·재생 자료](game-history.md)는 원천 검증을 마친 경기의 과거 기록과 재생 문구를 연결한다.

[공식 기록과 신장 관측·중계 사건 원본](game-original.md)은 경기 이력 다음에 추가할 수 있다.

[과거 판본의 종료 정보와 원천 검증](game-archive.md)은 원본 대조 다음에 판본별 근거와 채택 보조자료를 연결한다.

[추가 원본 자료](game-raw.md)는 판본별 검증 이후 중계 관측값, 이름 이력, 일정 판본과 공식 보조자료 원본을 연결한다.

## 설치와 재검증

새 전용 인스턴스에서 비어 있는 `bw_analysis_*` 데이터베이스와 그 소유자 `bw_owner`를 준비한다. 루프백 포트만 사용한다. 비밀번호는 저장소 밖의 별도 파일에 둔다. 예제 변수는 본인의 경로와 포트로 바꾼다.

```powershell
$env:BW_DATABASE = 'bw_analysis_local'
$env:BW_PORT = '55432'
$env:BW_KEY = 'D:/private/owner-key'
$bundle = 'D:/private/export'
corepack pnpm analysis:db init
corepack pnpm analysis:db validate $bundle
corepack pnpm analysis:db import $bundle
corepack pnpm analysis:db verify $bundle
```

- `init`은 [스키마](../database/analysis-v1.sql)를 한 트랜잭션에서 한 번 설치한다. 다른 앱의 DB를 지정하지 않는다. 분석용 계정에는 스키마 USAGE와 관계 SELECT만 부여한다. 소유자와 수입 CLI는 신뢰 경계 안에서만 사용한다.
- `validate`는 제약 검사·합계·재조회까지 실행하고 롤백한다. `import`는 성공하면 전체 구성 목록과 현재 포인터를 함께 반영한다. 첫 수입 이후 새 구성을 넣을 때에는 `import $bundle $previous`로 기대하는 현재 snapshot_id를 지정한다. 묶음은 **전체 교체 목록**이다. 빠진 경기는 과거 시점에만 남는다.
- `verify`는 묶음에 맞는 기존 S를 찾아 사실·판본·원천 증거·대회 구분·범위를 재대조한다. DB에 변경을 남기지 않는다. 실패는 0이 아닌 종료 코드로 보고한다. 과거 묶음을 다시 가져와도 현재 포인터는 과거로 돌아가지 않는다.
- `BW_DATABASE`를 같은 규격으로 초기화한 전용 `bw_test_*`로 바꾸고 `corepack pnpm test:analysis-db`로 합성 입력, 오류와 정정을 검증한다. 테스트는 매번 별도 데이터셋을 만든다.

## 전송 형식

UTF-8, BOM 없이 키 중복이 없는 JSON을 쓴다. manifest.json은 아래 순서로 JSON.stringify 한 줄, 각 파일은 행당 같은 직렬화와 LF 하나다. 파일명은 role에 .jsonl을 붙인다. 파일 목록 순서는 origin, game, game_team, participant, roster_position, batting_line, pitching_line, running_line, observed_play 순이다. 마지막 observed_play는 [관측 플레이 확장](retrosheet-common.md)을 설치한 경우에만 사용하는 선택 파일이다. 앞 세 개는 필수다. 열 이름·자료형은 SQL과 같다. 선택 열도 명시적으로 null을 쓴다. 날짜는 YYYY-MM-DD, 시각은 UTC 밀리초 ISO, 문자열은 NFC, 정수는 JSON 정수다. PK 오름차순으로 정렬하고 문자열은 UTF-8 바이트끼리 비교한다.

| 순서 | 필드와 의미                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | contract_version = analysis_v1, profile = game-base/1, dataset_id, league_id, namespace, source_kind, provider_version, adapter_version, synthetic (boolean), publication_policy = local-only, notice, scope_text |
| 2    | files 배열의 각 원소는 role, row_count, content_hash 순서다. 해시는 원본 전송 파일 전체 바이트의 소문자 SHA-256이다.                                                                                              |
| 3    | release_id는 1, 2의 객체를 공백 없이 직렬화한 SHA-256이다. acquired_at은 획득 시각이다.                                                                                                                           |

origin은 전송 전용이다. dataset_id, unit_id, revision(양의 원천 판본), source_unit_id, source_document_hash, source_projection_hash, source_bundle_hash, competition, classification_hash(없으면 null)를 경기마다 제공한다. 다른 행의 첫 세 열은 이 키를 따른다. 각 지문은 64자리 소문자 16진수다. 해시는 무결성 검사에 쓰며 배포자 인증이나 권리 확인을 대신하지 않는다. 개인 자료와 배포 권한이 확인되지 않은 출력은 공개 저장소 밖에 둔다.

## 지원 범위와 검증

- 21개 테이블에 자료·배포·판본·목록·근거·검증·범위, 경기·분류·양 팀, 선수·참가·수비 위치 및 개인·팀 역할별 기록을 저장한다. 나머지 31개 관계는 형식이 고정된 빈 뷰다. 투구·타석·플레이·보조자료는 이 단계에서 제공하지 않는다. 미제공과 관측 0행은 coverage의 availability와 observed_count로 구분한다. 모집단을 모르는 선수 및 역할별 기록의 completeness는 unknown이다.
- 선수와 팀은 데이터셋 안에서 원천 ID로 구분하고 경기 당시 표시명과 소속을 보존한다. 다른 ID나 동일 이름을 자동 통합하지 않는다. participant를 출전으로 세지 않는다. 기록은 반드시 같은 경기 판본과 팀의 참가자를 참조한다.
- 입력에 있는 역할별 수치는 해당 팀의 합산 가능한 전체 선수행을 전제로 한다. 구성원 중 한 명이라도 해당 수치가 null이면 팀 합계도 null이다. 전부 미확인인 팀 행은 만들지 않는다. 타격과 상대 투구의 PA/BF, 득점과 실점, 안타·홈런·볼넷·고의4구·사구·삼진은 양쪽 값이 있을 때 비교한다. 팀 투구 home_runs는 피홈런이다. 주루 득점은 역할별 별도 수치다.
- 전송 해시와 경기별 사실 지문은 별개다. 경기별로 profile과 관계 순서에 따라 원천 revision을 뺀 정준 행을 해시한다. 팀 합계는 재계산하고 재조회한다. 원천 판본·근거와 검사 버전은 별도로 해시한다. 하나라도 달라지면 새 내부 판본을 추가한다. 분류만 바뀌면 기록 판본을 재사용한다. 스냅샷은 구성 판본, 출처·정책, 식별 방식, 분류와 제공 범위를 고정한다.
- 읽을 때는 한 읽기 전용 일관 스냅샷에서 current_snapshot을 한 번 고정한다. 과거 조회는 보관한 snapshot_id를 지정한다. 다른 역할별 기록을 직접 조인하면 행이 중복될 수 있다.

```sql
SELECT g.season, count(*) AS games, sum(t.final_runs) AS runs
FROM analysis_v1.current_snapshot c
JOIN analysis_v1.snapshot_member m USING (dataset_id,snapshot_id)
JOIN analysis_v1.game_context x USING (dataset_id,snapshot_id,unit_id,revision)
JOIN analysis_v1.game g USING (dataset_id,unit_id,revision)
JOIN analysis_v1.game_team t USING (dataset_id,unit_id,revision)
WHERE c.dataset_id = $1 AND x.competition = 'regular' AND t.team_id = $2
  AND g.status = 'final' AND t.final_runs IS NOT NULL
GROUP BY g.season ORDER BY g.season;
```

## 전체·증분 자동 발행

발행 프로세스는 소유자 전용 CLI로 아래 두 명령을 호출한다. 분석 앱에 소유자 키를 전달하지 않는다.

- `corepack pnpm analysis:db head DATASET`은 현재 스냅샷 ID, 원문 단계 완료 여부, 경기별 원천 판본과 해시 및 대회 분류를 JSON으로 출력한다. 최초 스냅샷 ID는 `empty`다.
- `corepack pnpm analysis:db publish ROOT PREVIOUS`는 발행 전 읽어 둔 스냅샷 ID와 현재 값을 잠금 안에서 대조한다. ROOT 아래 base, flow, pitch, calendar, identity, reference, audit, history, original, archive, raw를 한 트랜잭션으로 검증하고 공개한다. 경기 누락, 원천 판본 후퇴, 같은 원천 판본의 해시 변경, 동시 발행 충돌은 전체 실패다.

ROOT에 `selection.json`이 있으면 변경된 경기 ID와 전체 원천 목록을 함께 검증한다. 원천의 문서·투영 해시가 같고 판본과 대회 종류가 유지된 경기는 이전 기록을 재사용한다. 일정·식별·기준표는 전체 표본에서 검증한다. 발행 직전 최종 회원 목록을 원천과 다시 대조한다.

최초 증분 발행에서 `database/analysis-increment.sql`과 기존 조회 뷰의 경기별 연결을 한 트랜잭션으로 설치한다. `increment_store.route`는 변경되지 않은 경기의 투구와 이력, 원문 묶음 ID를 직접 가리킨다. 이전 공개본의 연결을 순차적으로 따라갈 필요가 없다. 실행 결과의 `games`는 전체 경기 수, `transferred`는 이번에 전송한 경기 수다.

과거 경기의 투구 판본이 같아도 새 공식 일정이나 검증 근거가 연결될 수 있다. 이때 기존 이력의 연결을 유지하고 새 공개본에만 새 근거의 스냅샷 ID를 기록한다. 실패하면 이전 공개본에서 다시 시작한다. KBO 발행 프로세스의 실행 방법은 KBO Workbench의 `docs/analysis/common-db/automatic-publication.md`에 있다.
