# Yagoo Lab

Yagoo Lab(야구랩)은 여러 리그의 야구 기록을 분석하고 경기를 재생하는 로컬 앱입니다. Retrosheet 예제에서는 2024년 MLB 정규시즌 기록을 대조하고 득점기대값을 계산한 근거 플레이를 찾아볼 수 있습니다.

> The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.

## 다른 리그 연동

**[Yagoo Lab Data Specification](docs/analysis-db.md)**에서 공통 데이터 규격과 PostgreSQL 적재 절차를 확인하세요. [한 경기로 시작하기](docs/analysis-db.md#한-경기로-시작하기)는 가상 리그의 기록을 생성하고 분석 API에서 선수·팀 성적을 대조하는 예제입니다.

[필드 매핑](docs/analysis-db.md#리그별-필드-매핑) · [전송 형식](docs/analysis-db.md#전송-형식) · [투구·재생 등 확장 규격](docs/analysis-db.md#확장-규격) · [실제 MLB 변환 예제](docs/retrosheet-common.md)

## 공통 DB 분석 앱

[분석 서버와 웹](analysis/README.md)은 공통 PostgreSQL의 발행본에서 선수·팀·투구 분석, 예측 모델 관리와 경기 재생을 제공합니다. 아래 Retrosheet 데모와는 별도로 실행하며 [공통 분석 엔진](src/engine)을 공유합니다.

## 실행

Node.js 24.12 이상 24.x, Corepack과 Docker Compose v2가 필요합니다. 루트에서 아래 명령을 실행합니다. 패키지와 postgres:17-alpine 이미지의 최초 설치에는 네트워크가 필요합니다. 예제는 포함되어 있으며 실행 중 외부 자료를 요청하지 않습니다.

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm demo
```

[예제 열기](http://127.0.0.1:41867)에서 **예제 경기 가져오기**를 누르세요. 로컬 DB의 기존 기록을 그대로 보려면 **저장된 경기 열기**를 사용하세요.

1. 기록 대조에서 LA 다저스 5득점 7안타 0실책, 샌디에이고 2득점 4안타 2실책을 확인합니다. 380개 대조 항목의 계산값과 제공값을 펼쳐 볼 수 있습니다.
2. 타격 기록의 Shohei Ohtani 행에서 #19를 누릅니다. 다음 플레이에서 1루 주자가 2루로 이동합니다. 도루는 타석 완료로 집계되지 않습니다.
3. 타격 기록으로 돌아와 #68을 누릅니다. 8회 초 점수가 4대 2에서 5대 2로 바뀝니다. 새로고침해도 같은 봉인본의 같은 플레이가 열립니다.
4. 다시 가져오기를 눌러 기존 봉인본 재사용을 확인합니다.

## 2024 정규시즌 불러오기

기존 시즌 DB를 [공통 분석 DB로 변환하고 실제 MLB 기록을 대조하는 절차](docs/retrosheet-common.md)를 제공합니다. 분석 앱에서 KBO와 MLB를 전환하고, 선수·팀 성적과 경기별 플레이, 주자·아웃별 기대득점을 확인할 수 있습니다.

한 경기 데모가 기동한 뒤 서버만 Ctrl+C로 종료합니다. Python 3.11 이상과 [Retrosheet 2024 공식 ZIP](https://www.retrosheet.org/downloads/2024/2024csvs.zip)이 필요합니다. 압축을 풀지 않고 로컬 파일 경로를 넘깁니다. Windows는 python, 그 외는 python3 명령을 사용합니다.

```powershell
corepack pnpm season "C:/Downloads/2024csvs.zip"
corepack pnpm start
```

- [경기 찾기](http://127.0.0.1:41867/season)에서 팀, 날짜, 경기 ID나 특수 상황을 선택합니다. 단축 경기 4건은 제외 사유를 확인할 수 있습니다.
- [시즌 실측 RE24](http://127.0.0.1:41867/season/re24)에서 각 칸을 누르면 해당 상태에서 시작한 타석으로 이동합니다. [3회 초 도루](http://127.0.0.1:41867/games/mlb-regular-2024/SDN202403200/1/play/20)에서 플레이 가치와 투구열을 확인하고 기대득점 표로 돌아갈 수 있습니다.
- 같은 ZIP을 다시 넣으면 기존 경기의 내용과 지문을 대조해 재사용합니다. 실행 결과는 `.runtime/season-summary.json`에 남습니다. 작업 도중 중단되면 같은 명령을 재실행하세요. 앱은 시작할 때 완성된 확정 목록만 읽습니다.

## 운영

전용 Compose 프로젝트 baseball-seoul-demo, DB bw_seoul(127.0.0.1:54867), 볼륨 baseball-seoul-demo_storage를 사용합니다. 시즌 자료는 같은 공개 프로젝트 안의 별도 DB bw_regular_2024에 저장합니다. 최초 실행 시 .runtime/key에 임의의 로컬 접속 키를 생성합니다. 파일을 공유하거나 버전 관리에 포함하지 마세요. 이미 볼륨이 있는데 키가 없다면 실행을 중단합니다. 원래 작업 디렉터리의 키와 해당 볼륨이 한 쌍입니다. 여러 복제본에서 동시에 실행하지 마세요.

서버 중지는 Ctrl+C를 사용합니다. DB는 별도 실행되며 필요할 때 `docker stop baseball-seoul-demo-db-1`로 중지합니다. 재시작 시 동일한 작업 경로에서 `corepack pnpm demo`를 실행합니다. 서버만 재시작하려면 `corepack pnpm start`를 사용합니다. DB나 볼륨을 초기화하지 않습니다.

## 검증

```powershell
corepack pnpm check
corepack pnpm build
corepack pnpm integration
corepack pnpm exec playwright install chromium
corepack pnpm e2e
corepack pnpm verify
```

통합 시험은 실행 중인 전용 DB 서버에 임시 데이터베이스를 만들고 해당 시험에서 생성한 DB만 제거합니다. E2E는 실행 중인 웹 서버에 승인된 한 경기를 넣고 재입력합니다. 화면은 .runtime/shots에 저장됩니다.

시즌 적재 후 웹 서버가 실행 중일 때 `corepack pnpm test:season`으로 특수 경기, 24개 상태의 근거와 화면 이동을 시험합니다.

## 공통 계산

[분석 엔진](docs/architecture.md#공통-분석-엔진)은 경기 자료를 읽는 코드와 독립적으로 동작합니다. 현재 화면에서는 기본 타격 비율과 시즌 실측 RE24에 사용합니다.

### 선수와 팀의 두 기간 비교

정규시즌 적재 후 아래 명령을 실행합니다. 두 구간 모두 시작일과 종료일을 포함합니다.

```powershell
corepack pnpm compare batter ohtas001 20240320 20240320 20240321 20240321
corepack pnpm compare team LAN 20240320 20240320 20240320 20240321
corepack pnpm compare pitcher darvy001 20240320 20240320 20240320 20240321
corepack pnpm compare staff SDN 20240320 20240320 20240320 20240321
```

순서대로 타자, 팀 타격, 투수, 팀 투구입니다. Retrosheet ID와 2024년 경기일을 사용합니다.
결과 JSON에는 기간별 합계, 소속별 기록과 경기 링크, 제외 경기와 사유, 지표별 분자·분모와 차이(B−A)가 들어갑니다.
두 기간 중 한쪽에 표본이 없으면 해당 합계와 비교표는 null입니다. 이때 ID와 기간을 확인하세요.
선수 조회는 기간 내 모든 지원 경기를 다시 검증하므로 긴 구간은 시간이 걸립니다.

### 투구 분석 예제

```powershell
corepack pnpm pitches
```

DB 없이 [합성 투구](examples/pitches.ts) 5개와 대조군 20개로 구종 배합, 5×5 코스, 선구안, 진입각, 구질 군집과 구종별 반응을 계산합니다. 구종 A와 B는 각각 2/5이고, 나머지 1개는 구종과 좌표가 없습니다. 코스 지도에서 가운데 칸은 2/4입니다. 예제는 관측된 칸만 출력하며 전체 25칸은 [분석 함수](src/pitches.ts)에서 확인할 수 있습니다.

Retrosheet 투구 문자열로 속도나 구종, 위치를 추정하지 않습니다. 이 예제의 수치는 MLB 실측 기록과 무관합니다.

## 모델과 투구 시퀀스

```powershell
corepack pnpm models
```

[합성 자료](examples/models.ts)로 타석·카운트별 기대득점, 승리확률, 구장별 홈런·득점, 구질, 매치업 모델을 학습합니다. 2011~2013년으로 학습하고 2014년으로 평가합니다. 투구 추적 편향을 넣은 세 구장의 보정값과 연속 두 공의 거리도 출력합니다. 예제 결과로 실제 리그의 예측 성능을 판단할 수는 없습니다.

## 범위

[계약과 검증 근거](docs/architecture.md) · [원본 파일 목록](examples/seoul/manifest.json) · [자료 고지](data/NOTICE)

루트의 Retrosheet 데모는 서울 개막전 예제와 지정된 정규시즌 배포본을 지원합니다. 외부 업로드, 자동 수집, 투수별 투구 수, WPA, 배포본으로 학습한 예측 모델과 실측 투구 추적 자료 연동은 제공하지 않습니다. 소스 코드의 배포 라이선스는 미정입니다. 자료의 이용 조건과 코드 라이선스는 별개입니다.
