# Yagoo Lab 공통 DB 분석 서버와 웹

이 디렉터리의 서버는 PostgreSQL 16의 `analysis_v1` 발행본에서 경기와 분석 기준을 읽습니다. 선수·팀 기록, 기간 비교, 투구 및 타석 분석, 주루, 맞대결, 구장 보정, 모델 관리와 경기 재생을 제공합니다. [Retrosheet 데모](../README.md)와 공통 계산 모듈 [src/engine](../src/engine)을 공유합니다. 데모 DB는 별도입니다.

## 준비

[Yagoo Lab Data Specification](../docs/analysis-db.md)에 따라 발행된 데이터셋과 읽기 계정을 준비합니다. 서버는 봉인된 현재 발행본을 읽으며 DB를 변경하거나 원본 경기 자료를 수집하지 않습니다. 경기별 기본 기록만 들어 있는 발행본에서는 투구, 모델과 과거 판본 재생에 필요한 정보가 부족할 수 있습니다. 전체 기능은 각 기능의 상세 사실, 시즌별 기준, 식별 이력, 일정 및 재생 자료를 포함하는 발행본으로 검증했습니다.

| 설정                                | 용도                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `BW_HOST`                           | 로컬 기본 127.0.0.1, Docker Desktop 기본 host.docker.internal                            |
| `BW_PORT`, `BW_DATABASE`, `BW_USER` | 공통 PostgreSQL 포트와 데이터베이스 및 계정 이름                                         |
| `BW_DATASET`                        | 단일 리그에서 발행한 데이터셋 식별자                                                     |
| `BW_KEY`                            | 비밀번호 파일의 절대 경로. 저장소 외부에 보관합니다.                                     |
| `BW_DATA_DIR`                       | 모델·캐시·작업 상태를 보관할 전용 폴더. 기본은 이 디렉터리의 `.bw-analysis`입니다.       |
| `BW_AUTO_REFRESH`                   | 자동 모델 갱신 여부. 기본은 true이며 최초 연결에서 학습을 생략하려면 false로 지정합니다. |
| `BW_WEB_PORT`                       | Compose 웹 포트. 기본은 8082입니다.                                                      |

## 실행

위 설정을 셸에 지정하고 저장소의 `analysis` 디렉터리에서 실행합니다.

```powershell
docker compose up -d --build --wait
```

[선수 분석](http://127.0.0.1:8082/analysis/players)에서 선수를 선택하고 기간별 기록과 근거 경기를 확인합니다. 종료할 때는 `docker compose down`을 사용합니다. Compose는 API와 웹만 시작합니다.

로컬 개발은 Node.js 24와 pnpm 10.15.1을 사용합니다. API와 웹을 실행할 두 셸의 작업 폴더를 모두 `analysis`로 맞춥니다.

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm start
```

다른 셸에서 `corepack pnpm web`을 실행하면 [개발 웹](http://127.0.0.1:5187/)이 3000번 API 포트로 연결됩니다. `/health/ready`에서 DB와 작업 폴더 상태를 확인합니다. 분석 모델의 준비 여부는 모델 관리 화면에서 따로 확인합니다.

## 검증과 학습

- `corepack pnpm test`로 분석 전용 라우트, 준비 상태와 재시작, 코드 의존성, 재생 링크를 검사합니다. `BW_TEST_LIVE=1`을 추가하면 지정한 공통 DB의 읽기 전용 트랜잭션과 발행본도 확인합니다.
- 모델 작업은 웹에서 실행할 수 있습니다. CLI는 같은 폴더를 사용하는 API를 종료한 뒤 실행합니다. 예를 들어 `corepack pnpm train:run --through 2022`는 2022년까지의 자료로 득점기대값을 학습하고 2023년을 평가합니다. 카운트 기준은 `--count`, 승리확률은 `--win`을 사용합니다. 구장·구질·맞대결 모델은 각각 `train:park`, `train:quality`, `train:matchup`으로 실행합니다.
- DB에서 발행본을 바꾼 경우 모델·자료 해시와 조회 기준을 다시 확인합니다. 독립 실행 검증에는 자동 갱신을 끄고 동일한 발행본과 모델 파일을 지정합니다. 기존 계정과 데이터의 권한을 변경할 필요가 없습니다.

## 여러 리그를 한 앱에서 열기

하나의 리그와 발행본 계열을 한 데이터셋으로 등록합니다. 같은 PostgreSQL의 서로 다른 데이터셋과 서로 다른 서버의 DB를 함께 등록할 수 있습니다. 기존 연결 설정에서 `BW_DATASET` 대신 아래 예시처럼 `BW_LEAGUES`를 지정합니다. 예시 이름은 실제 발행한 DB와 데이터셋 이름으로 바꿉니다.

```powershell
$env:BW_LEAGUES = '[{"key":"north","dataset":"north-regular","label":"북부"},{"key":"south","database":"bw_analysis_south","dataset":"south-all","label":"남부"}]'
$env:BW_AUTO_REFRESH = 'false'
docker compose up -d --build --wait
```

- `key`는 소문자 영문자로 시작하고 소문자·숫자·하이픈만 쓰는 고유 주소입니다. `dataset`은 필수이며 `label`을 생략하면 DB의 `league_id`가 보입니다. 서버는 등록된 연결만 사용합니다. `host`·`port`·`database`·`user`·`keyFile`은 공통 환경 설정을 개별적으로 대체합니다. 별도 키 파일은 실행 환경에서 읽을 수 있는 경로가 필요합니다. Compose의 기본 암호 파일은 하나이며 추가 파일은 별도로 읽기 전용 마운트합니다.
- 첫 항목이 기존 `/analysis/players`와 `/api/v2/analysis/players`의 기본 리그입니다. `/l/south/analysis/players`, `/api/leagues/south/v2/analysis/players`처럼 명시할 수도 있습니다. `GET /api/v2/leagues`는 화면용 공개 설정만 반환합니다. 리그 선택 시 새 선수 목록부터 시작하고, 리그가 지정된 재생 링크와 뒤로 가기는 해당 리그를 유지합니다.
- 다중 리그 모델과 캐시는 `BW_DATA_DIR/leagues` 아래에서 키와 연결 대상별로 구분합니다. 기존 단일 리그 폴더를 자동 복사하지 않습니다. CLI는 `$env:BW_LEAGUE = 'south'`로 대상을 명시하고 `--through`로 마지막 학습 시즌을 지정합니다. 모델 관리 조회에서 시즌을 생략하면 최신 발행 시즌을 사용합니다.
- 서버를 시작할 때 등록한 모든 DB의 발행본과 규칙을 확인합니다. 실행 중 같은 규칙의 새 경기 발행본은 다시 읽습니다. 시즌 범위, 부분 기록 여부, 분석 기준이 달라지면 서버를 재시작하고 브라우저를 새로 고칩니다. 자동 갱신은 등록한 각 리그에서 별도로 동작합니다.

`BW_LEAGUES`에 둘 이상 등록하고 `BW_TEST_LEAGUES=1`로 `corepack pnpm test`를 실행하면 각 주소의 시즌과 스냅샷 해시를 DB에서 직접 조회한 값과 대조합니다. 이 검증은 별도의 임시 모델 폴더에서 실행합니다. 단일 리그 검증용 `BW_TEST_LIVE`는 함께 지정하지 않습니다.

## 자료와 계산 범위

분석에는 `analysis_v1` 형식이 필요합니다. 데모 DB나 원본 CSV를 직접 연결하는 기능은 없습니다. 리그 사이의 표본과 비교군을 합치지 않습니다.

- 통합 식별 자료가 없는 발행본은 데이터셋 안의 선수 ID로 조회합니다. 기존 선수 링크의 `source`는 원천 ID 조회를 표시합니다. 일반 통계에 필요한 항목이 빠진 시즌은 선수 목록에서 **경기별 제공 기록**으로 이동합니다. 타수·안타·볼넷·삼진·투수 아웃·투구 수를 확인할 수 있습니다. 미제공 항목을 0으로 가정하지 않습니다. 완전한 표본을 요구하는 통계 요청은 `422 partial_records`로 구분합니다.
- 타격·FIP 계수, 신장 비율 기반 존, 기준 구종, 구장 목록과 기준 구장, 연장 한도는 발행 자료에서 읽습니다. 모델은 앞선 정규 시즌과 직전 두 검증 시즌이 필요합니다. 현재 승률 모델은 정규 9이닝, 유한한 연장 한도와 무승부가 있고 자동 주자가 없는 규칙을 지원합니다.
- 트래킹은 측정 ID 대신 좌표축·원점·단위·변환 버전·관측면·유효일을 검증합니다. 현재 궤적 계산은 `native-xy-trajectory-z/1` 피트 규격과 지원되는 관측면을 사용합니다. 호환되지 않는 관측은 계산에서 제외합니다. 다른 측정 체계는 데이터 공급 측에서 지원 규격으로 변환해야 합니다. 한 리그에 여러 기준 구종이 섞이거나 같은 시즌의 대회별 존·구장 규칙이 충돌하면 임의의 기준을 선택하지 않습니다.
- 과거 판본과 재생에는 해당 확장 자료가 필요합니다. 원장 편집, 수집, 교정, 운영 DB 관리는 이 앱에 포함되지 않습니다.

## MLB 정규시즌 조회

[Retrosheet 변환과 검증](../docs/retrosheet-common.md)을 마친 DB의 데이터셋은 `mlb-regular-2024`입니다. 리그 목록의 각 연결은 이미 발행된 공통 DB를 가리킵니다. MLB를 첫 항목으로 등록하는 예입니다.

```powershell
$env:BW_LEAGUES = '[{"key":"mlb","dataset":"mlb-regular-2024","label":"MLB"},{"key":"kbo","database":"bw_analysis_local","dataset":"kbo-local","label":"KBO"}]'
```

관측 플레이가 발행된 리그는 선수 기본 기록, 경기별 기록, 선수·팀 순위와 기대득점을 제공합니다. 날짜 링크는 해당 경기 판본의 플레이 표를 엽니다. 자동 모델 학습은 비활성화됩니다. 등판별 투구 수나 스트라이크가 누락된 경우 해당 합계는 —로 표시합니다.
