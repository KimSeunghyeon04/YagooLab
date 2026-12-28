# Yagoo Lab Data Specification

다른 리그의 경기 기록을 Yagoo Lab 분석 앱에 연결하는 공통 데이터 규격이다. 리그별 변환기가 원본을 **전송 묶음**(파일 목록과 기록 파일)으로 만들면, Yagoo Lab이 이를 검증하고 PostgreSQL에 **스냅샷**(함께 조회할 경기 판본 목록)으로 저장한다. 분석 앱은 선택한 데이터셋의 현재 스냅샷을 읽는다. 별도 수집 앱이나 비공개 저장소가 필요하지 않다.

**DB 계약** `analysis_v1` · **기본 전송 형식** `game-base/1` · **실행 환경** PostgreSQL 16 (UTF-8), Node.js 24.12 이상 24.x, Corepack 및 pnpm 10.15.1

[한 경기로 시작하기](#한-경기로-시작하기) · [리그별 필드 매핑](#리그별-필드-매핑) · [전송 형식](#전송-형식) · [확장 규격](#확장-규격) · [정정과 재발행](#정정과-재발행) · [오류 진단](#오류-진단)

## 어떤 자료가 필요한가

| 목표                                 | 변환기가 제공할 자료                                 | 확인할 결과                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 경기와 최종 점수 저장                | `origin`, `game`, `game_team`                        | 현재 경기 목록과 양 팀 점수. 이 세 파일만으로 선수 기록은 생기지 않는다.                                                          |
| 선수·팀 성적 비교                    | 위 세 파일에 `participant`와 해당 역할의 기록을 추가 | 선수 목록, 시즌별 타격·투구 집계. 일부 필드가 빠진 시즌은 [부분 기록](../analysis/README.md#자료와-계산-범위)으로 처리될 수 있다. |
| 원문 사건과 주자 상태, 실측 기대득점 | 기본 묶음에 [관측 플레이](retrosheet-common.md) 추가 | 관측 플레이 표와 해당 조건을 충족하는 반이닝의 기대득점. 개별 투구나 자동 재생 자료는 생성되지 않는다.                            |
| 구종·코스·구질, 모델, 판본별 재생    | [상세 확장](#확장-규격)을 순서대로 적용              | 각 기능의 투구·측정·규정·기준표·이력과 표본 요건을 별도로 확인한다.                                                               |

## 한 경기로 시작하기

가상 리그 **Island League**의 2025년 정규시즌 한 경기를 넣는다. 원정 Waves가 첫 타자 A1의 솔로 홈런으로 Gulls를 1–0으로 이긴다. 양 팀 모두 9명이 타격하고 9번 타자가 완투한다. 아래 순서로 진행한 뒤 예제의 기록 생성 부분을 자신의 리그 변환기로 바꾼다.

### 1. 빈 DB 준비

저장소 루트에서 PowerShell을 사용한다. PostgreSQL 관리자가 별도 인스턴스에 로그인 역할 `bw_owner`와 `island_reader`를 만들고, `bw_owner`가 소유한 빈 DB `bw_analysis_island`를 준비한다. 두 계정의 비밀번호는 각각 저장소 밖의 UTF-8 파일에 한 줄로 보관한다. 예시 경로와 포트는 환경에 맞게 바꾼다.

```powershell
corepack pnpm install --frozen-lockfile
$env:BW_DATABASE = 'bw_analysis_island'
$env:BW_PORT = '55432'
$env:BW_KEY = 'D:/private/owner.key'
$bundle = 'D:/private/island-2025'
corepack pnpm analysis:db init
```

[기본 CLI](../scripts/analysis-db.ts)는 `127.0.0.1`의 `bw_analysis_*` 또는 `bw_test_*` DB에 `bw_owner`로 접속한다. `init`은 빈 DB에 [기본 SQL](../database/analysis-v1.sql)을 한 번 설치한다. 기존 서버의 운영 DB나 Retrosheet 데모 DB를 지정하지 않는다.

### 2. 기본 묶음 생성

아래 코드를 저장소 밖의 `D:/private/island.mjs`로 저장한다. 상위 폴더는 미리 만들고, 출력 폴더 `$bundle`은 새 경로를 지정한다. 예제는 외부 패키지 없이 실행된다.

<details>
<summary>island.mjs 전체 코드 보기</summary>

```js
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
mkdirSync(dir); // 기존 묶음은 덮어쓰지 않는다.
const sha = (s) => createHash("sha256").update(s).digest("hex");
const json = JSON.stringify;
const key = { dataset_id: "island-2025", unit_id: "G001", revision: 1 };
const rows = {
  game: [
    {
      season: 2025,
      official_date: "2025-04-01",
      status: "final",
      completion_date: "2025-04-01",
      scheduled_start: null,
      actual_start: null,
      doubleheader_no: null,
      scheduled_innings: 9,
      stadium_label: null,
      end_reason: null,
      normal_end: true,
      final_state_id: null,
    },
  ],
  game_team: [],
  participant: [],
  batting_line: [],
  pitching_line: [],
};
for (const side of ["away", "home"]) {
  const away = side === "away";
  const team_id = away ? "A" : "H";
  const allowed = away ? 0 : 1;
  rows.game_team.push({
    side,
    team_id,
    display_name: away ? "Waves" : "Gulls",
    final_runs: away ? 1 : 0,
  });
  for (let i = 1; i <= 9; i++) {
    const player_id = team_id + i;
    const hr = away && i === 1 ? 1 : 0;
    rows.participant.push({
      side,
      player_id,
      display_name: "Player " + player_id,
      roster_order: i,
      starter: true,
      batting_order: i,
      appeared: true,
    });
    rows.batting_line.push({
      side,
      player_id,
      plate_appearances: 3 + hr,
      at_bats: 3 + hr,
      runs: hr,
      hits: hr,
      doubles: 0,
      triples: 0,
      home_runs: hr,
      runs_batted_in: hr,
      walks: 0,
      intentional_walks: 0,
      hit_by_pitch: 0,
      strikeouts: 0,
      sacrifice_bunts: 0,
      sacrifice_flies: 0,
    });
  }
  rows.pitching_line.push({
    side,
    player_id: team_id + "9",
    batters_faced: 27 + allowed,
    outs_recorded: 27,
    hits: allowed,
    runs: allowed,
    earned_runs: allowed,
    walks: 0,
    intentional_walks: 0,
    hit_by_pitch: 0,
    strikeouts: 0,
    pitches: null,
    strikes: null,
    home_runs_allowed: allowed,
  });
}
const origin = [
  {
    source_unit_id: "G001",
    source_document_hash: sha(json({ game: "G001", solo: "A1" })),
    source_projection_hash: sha(json(rows)),
    source_bundle_hash: sha(json(["island-fixture-v1", key, rows])),
    competition: "regular",
    classification_hash: null,
  },
];
const files = Object.entries({ origin, ...rows }).map(([role, records]) => {
  const data = records.map((r) => json({ ...key, ...r }) + "\n").join("");
  writeFileSync(join(dir, role + ".jsonl"), data);
  return { role, row_count: records.length, content_hash: sha(data) };
});
const body = {
  contract_version: "analysis_v1",
  profile: "game-base/1",
  dataset_id: key.dataset_id,
  league_id: "ISL",
  namespace: "island",
  source_kind: "fixture",
  provider_version: "1",
  adapter_version: "1",
  synthetic: true,
  publication_policy: "local-only",
  notice: "Synthetic example",
  scope_text: "One regular game",
  files,
};
const manifest = {
  ...body,
  release_id: sha(json(body)),
  acquired_at: "2025-04-02T00:00:00.000Z",
};
writeFileSync(join(dir, "manifest.json"), json(manifest) + "\n");
```

</details>

```powershell
node D:/private/island.mjs $bundle
corepack pnpm analysis:db validate $bundle
corepack pnpm analysis:db head island-2025
corepack pnpm analysis:db import $bundle
corepack pnpm analysis:db verify $bundle
```

| 검사 지점                   | 처음 실행할 때의 기대값                                                           |
| --------------------------- | --------------------------------------------------------------------------------- |
| 생성 파일                   | `manifest.json`과 JSONL 6개. 순서대로 1, 1, 2, 18, 18, 2행                        |
| `validate` 직후의 `head`    | `snapshot: "empty"`, `games: []`. 검증은 재조회 후 롤백한다.                      |
| `import`                    | `games: 1`, `new_revisions: 1`, `current: true`. 반환된 `snapshot_id`를 기록한다. |
| `verify`와 동일 묶음 재입력 | 같은 `snapshot_id`, `known: true`, `new_revisions: 0`                             |

각 명령의 종료 코드를 확인하고 실패하면 다음 단계로 넘어가지 않는다. `verify`는 입력에 맞는 봉인본을 찾아 기록·원천 근거·분류·제공 범위를 재대조한다. 과거 봉인본도 검증할 수 있으므로 현재 서비스 대상을 확인할 때는 `head`의 `snapshot`과 비교한다.

### 3. 읽기 계정으로 앱 연결

같은 DB에서 소유자로 아래 SQL을 실행한다. `island_reader`는 쓰기 권한이나 소유자 역할이 없는 별도 계정이다. 이후 새 확장 테이블이나 뷰가 생기면 해당 객체의 조회 권한도 확인한다.

```sql
GRANT USAGE ON SCHEMA analysis_v1 TO island_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA analysis_v1 TO island_reader;
```

기존 포트와 DB 이름을 유지하고 **읽기 계정의 키로 교체**한다. 아래는 로컬 서버를 실행하는 예다. 소유자 명령을 다시 실행할 때는 앞의 소유자 설정을 사용한다.

```powershell
$env:BW_USER = 'island_reader'
$env:BW_KEY = 'D:/private/reader.key'
$env:BW_LEAGUES = '[{"key":"island","dataset":"island-2025","label":"Island League"}]'
$env:BW_DATA_DIR = 'D:/private/island-cache'
$env:BW_AUTO_REFRESH = 'false'
Set-Location analysis
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm start
```

새 PowerShell에서 기본 API 포트 3000으로 확인한다.

```powershell
$url = 'http://127.0.0.1:3000'
Invoke-RestMethod "$url/health/ready"
Invoke-RestMethod "$url/api/v2/leagues"
$api = "$url/api/leagues/island/v2/analysis"
(Invoke-RestMethod "$api/players").Count
$bat = Invoke-RestMethod "$api/statistics/batting?season=2025&group=player&page=1&limit=200"
$bat.rows | Where-Object playerId -eq 'A1' | Select-Object teamId,atBats,hits,homeRuns,runs
```

목록은 선수 **18명**, A1은 **A팀 4타수 1안타 1홈런 1득점**이다. `group=team`으로 바꾸면 A팀 28타석, H팀 27타석이다. `group=player`로 `statistics/pitching`을 조회하면 두 선발 모두 27아웃, H9는 28타자 상대 1실점이다.

웹으로 보려면 두 번째 셸에서 저장소의 `analysis` 폴더로 이동해 `corepack pnpm web`을 실행하고 [선수·팀 성적](http://127.0.0.1:5187/l/island/analysis/statistics)을 연다. 2025년 정규시즌 타격 18행 중 Player A1의 타율은 0.250, 장타율은 1.000, OPS는 1.250이다.

선수 목록에서 Player A1을 선택하면 **기본 기록**과 **경기별** 탭이 보인다. 기본 묶음에서는 경기 날짜가 일반 텍스트로 표시된다. 관측 플레이를 함께 발행한 리그에서는 날짜가 관측 플레이 표로 연결된다.

`GET /api/v2/leagues`의 `recordsOnly`는 현재 발행본에 상세 플레이(`play`)가 없으면 `true`다. 이때 투구·상황별·맞대결·재생·모델 API는 등록되지 않으며 직접 호출하면 HTTP 404를 반환한다. `observations`는 별도의 관측 자료 제공 여부를 나타낸다. 상세 플레이가 추가되거나 사라지면 서버를 재시작하고 웹을 새로 고친다.

다른 리그는 [다중 리그 설정](../analysis/README.md#여러-리그를-한-앱에서-열기)에 따라 배열에 추가한다. 첫 항목이 기본 리그다. 리그 목록·시즌 범위·부분 기록 여부·분석 기준이 바뀌면 API를 재시작하고 웹을 새로 고친다.

## 리그별 필드 매핑

| 식별자                      | 예제          | 정하는 기준                                                                                                                        |
| --------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `league_id`                 | `ISL`         | 리그 식별자. 웹 표시명은 별도의 `label`로 지정할 수 있다.                                                                          |
| `dataset_id`                | `island-2025` | 한 리그에서 함께 조회·갱신할 기록 집합. 여러 시즌을 함께 비교하려면 같은 데이터셋에 포함한다. 앱 설정의 `dataset`과 일치해야 한다. |
| `namespace`                 | `island`      | 원천 ID 체계. 같은 데이터셋에서는 리그, 원천 종류, 이름 공간, 합성 여부, 공개 정책, 고지문을 고정한다.                             |
| `key`                       | `island`      | 앱 URL에 쓰는 고유 이름. 소문자로 시작하고 소문자·숫자·하이픈으로 최대 40자다. 전송 파일에는 넣지 않는다.                          |
| `unit_id`, `source_unit_id` | `G001`        | 각각 데이터셋 안의 안정적인 경기 키와 원천 경기 키. 정정해도 같은 경기의 키는 유지한다. 더블헤더는 별개 경기다.                    |
| `revision`                  | `1`           | 입력은 원천 판본 번호다. 한 묶음에 경기당 한 판본만 넣는다. DB 내부 판본 번호는 적재기가 결정하므로 같다고 가정하지 않는다.        |
| `team_id`, `player_id`      | `A`, `A1`     | 숫자 모양이어도 문자열로 유지한다. 이름이 같아도 ID를 합치지 않는다. 이적은 경기별 소속으로 기록한다.                              |

모든 기본 행에 `dataset_id`, `unit_id`, `revision`을 넣는다. 아래 순서로 제공하는 파일만 `manifest.json`의 `files`에 나열한다. **처음 세 파일은 필수**이며 최소 한 경기가 필요하다. 파일명은 표의 이름에 `.jsonl`을 붙인다.

| 파일              | 경기당 행 수와 연결         | 변환 시 주의점                                                                               |
| ----------------- | --------------------------- | -------------------------------------------------------------------------------------------- |
| `origin`          | 1행                         | 전송 전용. 출처와 대회 종류를 기록한다.                                                      |
| `game`            | 1행                         | 시즌과 공식 경기일, 상태를 보존한다. 경기 흐름을 넣기 전 `final_state_id`는 `null`이다.      |
| `game_team`       | 서로 다른 팀 2행            | `side`는 `away`, `home` 순이다. 득점 미확정은 `null`, 무득점은 `0`이다.                      |
| `participant`     | 팀별 선수당 1행             | 명단 등록과 실제 출장은 다르다. `appeared`와 `starter`를 구분한다.                           |
| `roster_position` | 선수별 수비 위치 순번당 1행 | 해당 경기·팀·선수의 명단 행을 참조한다.                                                      |
| `batting_line`    | 타자별 1행                  | 타석과 타수를 구분한다. 볼넷에는 고의사구가 포함된다.                                        |
| `pitching_line`   | 투수별 1행                  | 이닝은 아웃 수로 변환한다. 5⅔이닝은 `outs_recorded: 17`이다. 피홈런은 `home_runs_allowed`다. |
| `running_line`    | 주자별 1행                  | 도루·도루 실패·견제사 등을 구분한다.                                                         |
| `observed_play`   | 관측 플레이 번호당 1행      | 별도 [관측 스키마](../database/analysis-observed.sql)가 필요하다.                            |

`season`은 분석 앱이 지원하는 1000~2200 범위의 정수다. `competition`은 `regular`, `preseason`, `postseason`, `allstar`, `other`, `unknown` 중 하나다. 정규시즌 분석은 `regular`를 사용한다. `game.status`는 `scheduled`, `in_progress`, `final`, `suspended`, `cancelled`, `other`, `unknown` 중 하나다. 경기 상태와 대회 종류는 독립적으로 매핑한다.

### 열 이름과 결측값

[기본 SQL의 테이블 정의](../database/analysis-v1.sql#L183-L317)에서 자료형·허용값·참조 제약을 확인한다. 설치한 DB의 열 목록은 아래 쿼리로 추출할 수 있다. 전송 전용 `origin`은 다음 절을 따른다.

```sql
SELECT table_name, ordinal_position, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'analysis_v1'
  AND table_name IN ('game','game_team','participant','roster_position',
                     'batting_line','pitching_line','running_line','observed_play')
ORDER BY table_name, ordinal_position;
```

- 파일을 제공할 때는 각 행에 모든 열을 쓴다. 모르는 선택값은 `null`로 두고, 필드 생략·빈 문자열·문자열 숫자·임의의 0을 쓰지 않는다. 항목을 하나도 모르는 선수의 역할별 기록 행은 만들지 않는다.
- 파일 생략은 해당 영역 미제공이다. 관측 결과가 0행이라면 빈 파일에 `row_count: 0`과 빈 바이트열의 해시를 지정한다. 선수 기록 일부만 확보했다면 이를 팀 전체 합계처럼 제공하지 않는다.
- 실자료에서는 `synthetic: false`와 실제 출처·버전·이용 조건을 기록한다. 예제의 지문 대신 해당 경기의 원천 문서, 변환 결과, 원본 묶음에서 각각 재현할 수 있는 지문을 계산한다. 분석 앱은 원본을 다시 수집해 진위를 판별하지 않는다.

## 전송 형식

[파일 검사 규칙](../src/analysis-profile.ts)과 [적재 및 재조회 검사](../src/analysis-load.ts)는 기본 프로필에 적용된다. 다른 언어로 변환기를 작성할 때도 다음 바이트 표현을 맞춘다.

- UTF-8(BOM 없음), NFC 문자열, 중복 키 없는 JSON을 사용한다. 한 행은 JavaScript의 `JSON.stringify` 결과와 같아야 한다. 들여쓰기, 구분자 뒤 공백, CRLF를 넣지 않는다. JSONL의 마지막 행에도 LF를 붙인다.
- 날짜는 `YYYY-MM-DD`, 시각은 UTC 밀리초 ISO 형식, 예를 들어 `2025-04-02T00:00:00.000Z`다. 정수와 불리언은 JSON의 해당 자료형을 사용한다.
- 파일 안에서는 존재하는 키만 골라 `unit_id → revision → side → player_id → position_order → play_number` 순으로 오름차순 정렬한다. 문자열은 UTF-8 바이트, 정수는 숫자 크기로 비교하며 중복 키는 허용하지 않는다.
- `manifest.json`은 다음 순서로 한 줄을 쓴다. `content_hash`는 마지막 LF를 포함한 파일 전체로 계산한다. `release_id`는 `release_id`와 `acquired_at`을 추가하기 전 객체의 직렬화 결과로 계산하며 끝에 LF를 붙이지 않는다. 두 해시 모두 SHA-256 소문자 16진수다.

| 순서 | 필드와 의미                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | contract_version = analysis_v1, profile = game-base/1, dataset_id, league_id, namespace, source_kind, provider_version, adapter_version, synthetic (boolean), publication_policy = local-only, notice, scope_text |
| 2    | files 배열의 각 원소는 role, row_count, content_hash 순서다. 해시는 원본 전송 파일 전체 바이트의 소문자 SHA-256이다.                                                                                              |
| 3    | release_id는 1, 2의 객체를 공백 없이 직렬화한 SHA-256이다. acquired_at은 획득 시각이다.                                                                                                                           |

origin은 전송 전용이다. dataset_id, unit_id, revision(양의 원천 판본), source_unit_id, source_document_hash, source_projection_hash, source_bundle_hash, competition, classification_hash(없으면 null)를 경기마다 제공한다. 다른 행의 첫 세 열은 이 키를 따른다. 각 지문은 64자리 소문자 16진수다. 해시는 무결성 검사에 쓰며 배포자 인증이나 권리 확인을 대신하지 않는다. 개인 자료와 배포 권한이 확인되지 않은 출력은 공개 저장소 밖에 둔다.

## 기본 기록의 집계와 조회

- 기본 스키마는 21개 테이블에 자료·배포·판본·목록·근거·검증·범위, 경기·분류·양 팀, 선수·참가·수비 위치 및 개인·팀 역할별 기록을 저장한다. 상세 확장용 뷰는 열 구조만 있고 행이 없다. 투구·타석·플레이·보조자료는 이 단계에서 제공하지 않는다. 미제공과 관측 0행은 coverage의 availability와 observed_count로 구분한다. 모집단을 모르는 선수 및 역할별 기록의 completeness는 unknown이다.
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

## 확장 규격

**관측 플레이 경로**는 기본 스키마 설치 후 `corepack pnpm analysis:db init-observations`를 한 번 실행하고 기본 묶음에 `observed_play.jsonl`을 포함한다. [Retrosheet 실자료 예제](retrosheet-common.md)와 [변환기](../scripts/retrosheet-common.ts)를 참고한다. 관측 플레이는 다음 상세 확장의 선행 조건이 아니다.

**상세 기록 경로**는 기본 스냅샷부터 아래 순서로 진행한다. 필요한 단계까지 직전 단계의 `snapshot_id`를 부모로 넘긴다. 각 단계의 `import`와 `verify`에는 동일한 부모 ID를 쓴다. `flow`와 `pitch`는 먼저 `stage`로 전송 파일을 검사한다. 필수 파일, 빈 파일 허용 여부, 키 순서는 각 프로필의 문서를 따른다.

| 순서 | 프로필과 전송 문서                    | 추가하는 자료                                 | DB 정의                                   |
| ---- | ------------------------------------- | --------------------------------------------- | ----------------------------------------- |
| 1    | [game-flow/1](game-flow.md)           | 타석, 플레이, 전후 상태, 주자 이동, 교체      | [SQL](../database/analysis-flow.sql)      |
| 2    | [game-pitch/1](game-pitch.md)         | 개별 투구, 판정, 트래킹, 구종, 스트라이크존   | [SQL](../database/analysis-pitch.sql)     |
| 3    | [game-calendar/1](game-calendar.md)   | 종료 정보, 경기 규정, 구장, 일정              | [SQL](../database/analysis-calendar.sql)  |
| 4    | [game-identity/1](game-identity.md)   | 선수·팀 통합 ID와 소속 이력                   | [SQL](../database/analysis-identity.sql)  |
| 5    | [game-reference/1](game-reference.md) | 타격 가중치, FIP 계수, 존·궤적·구장 보정 기준 | [SQL](../database/analysis-reference.sql) |
| 6    | [game-audit/1](game-audit.md)         | 투타·신장·트래킹 채택 근거와 검증 결과        | [SQL](../database/analysis-audit.sql)     |
| 7    | [game-history/1](game-history.md)     | 과거 판본, 정정 공지, 재생용 중계 문구        | [SQL](../database/analysis-history.sql)   |
| 8    | [game-original/1](game-original.md)   | 공식 기록, 신장 관측, 중계 관리 사건          | [SQL](../database/analysis-original.sql)  |
| 9    | [game-archive/1](game-archive.md)     | 과거 판본별 종료 정보, 보조자료, 원천 검증    | [SQL](../database/analysis-archive.sql)   |
| 10   | [game-raw/1](game-raw.md)             | 추가 원본 관측, 이름 이력, 일정 판본          | [SQL](../database/analysis-raw.sql)       |

개별 투구를 관측하지 않았다면 누적 투구열로 좌표나 구종을 추정하지 않는다. 재생에는 경기 흐름과 투구, 해당 판본의 이력·중계 자료가 필요하다. 측정 좌표계, 모델 학습 시즌과 경기 규정에 따른 제한은 [분석 앱의 자료와 계산 범위](../analysis/README.md#자료와-계산-범위)를 확인한다.

## 정정과 재발행

`analysis:db import`는 **전체 경기 목록**을 발행한다. 새 경기 한 건만 담아 보내면 기존 경기는 새 목록에서 빠진다. 기본 기록만 운영할 때는 저장소 루트의 소유자 셸에서 먼저 `head`의 `snapshot` 값을 저장하고, 정정한 경기의 원천 판본·지문과 모든 파일의 행 수·해시를 반영한 전체 묶음을 준비한다.

```powershell
$previous = (node scripts/analysis-db.ts head island-2025 | ConvertFrom-Json).snapshot
$next = 'D:/private/island-2025-revised'
corepack pnpm analysis:db validate $next
corepack pnpm analysis:db import $next $previous
corepack pnpm analysis:db verify $next
corepack pnpm analysis:db head island-2025
```

`head` 결과의 `games` 배열은 경기별로 `[unit_id, 원천 판본, 원천 문서 해시, 투영 해시, competition, classification_hash]`를 담는다. 현재 목록의 경기 키·건수와 새로 계산한 팀 합계를 대조한다. 동일 묶음은 기존 판본을 재사용하며 과거 묶음을 다시 넣어도 현재 포인터를 과거로 돌리지 않는다. 상세 확장까지 한 번에 갱신하려면 아래 전체·증분 자동 발행 절차를 따른다.

## 오류 진단

| 증상                                            | 먼저 확인할 곳                                                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid release hash` / `File digest mismatch` | 본문 직렬화 순서, 실제 파일의 UTF-8 바이트와 마지막 LF, 행 수, 변경된 파일 목록을 확인한다.                                                                                             |
| `fields` / `PK order` / `revision`              | 오류에 표시된 파일과 행에서 선택 열 누락, 키 중복·정렬, `origin` 판본을 확인한다.                                                                                                       |
| `Team / opponent mismatch`                      | 두 팀의 최종 득점과 타자 득점·상대 투수 실점, PA와 BF, 안타·피홈런 등 대응 합계를 대조한다.                                                                                             |
| `Expected previous snapshot differs`            | 다른 발행자가 먼저 갱신했다. 새 `head`를 읽고 전체 대상 목록을 다시 구성한다.                                                                                                           |
| `No matching sealed snapshot`                   | `validate`만 했는지, `import`에 성공한 동일 묶음과 DB인지 확인한다.                                                                                                                     |
| 앱에 선수가 없거나 `422 partial_records`        | 앱의 `dataset`, `regular` 분류, 명단과 역할별 행, [시즌별 필수 통계 열](../analysis/apps/server/src/league-profile.ts)을 확인한다. 미제공 값은 그대로 두고 경기별 제공 기록을 이용한다. |

추가 회귀 검사는 [기본 적재 테스트](../tests/analysis-db.ts)를 참고한다. 기본 규격을 초기화한 별도 `bw_test_*` DB에 소유자로 연결하고 `corepack pnpm test:analysis-db`를 실행한다. 테스트는 별도 데이터셋을 만든다.

## 전체·증분 자동 발행

발행 프로세스는 소유자 전용 CLI로 아래 두 명령을 호출한다. 분석 앱에 소유자 키를 전달하지 않는다.

- `corepack pnpm analysis:db head DATASET`은 현재 스냅샷 ID, 원문 단계 완료 여부, 경기별 원천 판본과 해시 및 대회 분류를 JSON으로 출력한다. 최초 스냅샷 ID는 `empty`다.
- `corepack pnpm analysis:db publish ROOT PREVIOUS`는 발행 전 읽어 둔 스냅샷 ID와 현재 값을 잠금 안에서 대조한다. ROOT 아래 base, flow, pitch, calendar, identity, reference, audit, history, original, archive, raw를 한 트랜잭션으로 검증하고 공개한다. 경기 누락, 원천 판본 후퇴, 같은 원천 판본의 해시 변경, 동시 발행 충돌은 전체 실패다.

ROOT에 `selection.json`이 있으면 변경된 경기 ID와 전체 원천 목록을 함께 검증한다. 원천의 문서·투영 해시가 같고 판본과 대회 종류가 유지된 경기는 이전 기록을 재사용한다. 일정·식별·기준표는 전체 표본에서 검증한다. 발행 직전 최종 경기 목록을 원천과 다시 대조한다.

`selection.json`의 `ids`는 이번에 전송하는 경기 키 목록, `rows`는 새 발행본에 남을 전체 경기의 목록이다. 각 행은 위 `head`의 `games`와 같은 순서를 쓴다. 두 목록에는 중복이 없어야 하며 모든 `ids`가 `rows`에 포함되어야 한다.

최초 증분 발행에서 [증분 발행 SQL](../database/analysis-increment.sql)과 기존 조회 뷰의 경기별 연결을 한 트랜잭션으로 설치한다. `increment_store.route`는 변경되지 않은 경기의 투구와 이력, 원문 묶음 ID를 직접 가리킨다. 이전 공개본의 연결을 순차적으로 따라갈 필요가 없다. 실행 결과의 `games`는 전체 경기 수, `transferred`는 이번에 전송한 경기 수다.

과거 경기의 투구 판본이 같아도 새 공식 일정이나 검증 근거가 연결될 수 있다. 이때 기존 이력의 연결을 유지하고 새 공개본에만 새 근거의 스냅샷 ID를 기록한다. 실패하면 이전 공개본에서 다시 시작한다. [통합 발행기](../src/bundle-publish.ts)와 [증분 선택 규칙](../src/increment.ts)을 참고한다. `head`의 `complete`는 원문 단계 연결 여부다. 기본형만 발행한 경우에는 정상적으로 `false`가 나온다.
