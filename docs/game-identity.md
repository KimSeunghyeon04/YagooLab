# 선수·팀 식별자와 소속 이력 · game-identity/1

[경기 정보](game-calendar.md)를 수입한 뒤 같은 경기 판본을 참조하는 새 스냅샷을 게시한다. 선수와 팀의 원키, 당시 명단, 팀 이름, 경기별 집계는 유지한다. 이름이 같아도 원키를 자동으로 합치지 않는다. 데이터와 원천 파일은 공개 저장소 밖에서 관리한다.

## 실행

[기본 DB](analysis-db.md)의 환경 변수를 사용한다. 두 명령에 같은 기준 시점을 넣는다.

```powershell
$dir = 'D:/private/game-identity'
$prior = '경기 정보 수입 때 받은 snapshot_id'
corepack pnpm analysis:identity import $dir $prior
corepack pnpm analysis:identity verify $dir $prior
```

[입력 계약](../src/identity.ts)은 [경기 정보와 같은 봉투 형식](game-calendar.md)을 사용한다. profile은 game-identity/1이고 content_hash는 identity.json의 지문이다. games에는 경기별 원천 판본과 문서·투영 지문, 날짜, 대회 분류와 명단 수를 넣는다. links는 경기에서 관측된 선수와 팀을 각각 한 번씩 포함한다. profiles, clubs는 검토한 선수 정보와 순서 있는 경력이다. registry, stints는 채택한 등록 이력이다. 비어 있는 배열은 그대로 제공한다. career_hash와 birth_hash는 해당 입력 묶음의 지문이다.

수입기는 기준 스냅샷의 경기 집합과 명단, 각 선수·팀의 키를 대조한다. 이전 규정·일정·구장과 투구 연결을 재사용하고 새 식별자 매핑 지문을 기록한다. 쓰기와 재조회가 모두 성공해야 현재 스냅샷을 바꾼다. 같은 묶음과 같은 기준 시점으로 다시 실행하면 기존 결과를 확인한다.

## 읽기

| 관계                                    | 의미                                                                                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| identity_link                           | 선수와 팀을 entity_kind로 구분한다. entity_id는 원키, canonical_id는 같은 데이터셋·종류의 대표 원키다. 자기 자신을 가리킬 수 있다. 확률을 알 수 없으면 confidence는 null이다.                 |
| identity_source                         | 공급자의 identity_key, 통합 catalog_id, 판정 상태 resolution을 보존한다. provisional은 잠정 식별자이며 다른 ID로 자동 병합하지 않는다.                                                        |
| player_season                           | 올스타를 제외한 명단에서 본 선수 원키·시즌·팀 원키별 한 행이다. 이름은 마지막으로 확인한 날짜의 이름이 유일할 때만 제공한다. 실제 등록·퇴단 날짜는 명단에서 계산하지 않는다.                  |
| player_club_span                        | 대표 선수와 대표 팀 기준으로 같은 시즌의 명단 관측을 시간순으로 묶는다. 다른 구단을 거쳐 복귀하면 별도 구간이다. first_seen과 last_seen은 관측한 경기일이며 중간 등록 상태를 보장하지 않는다. |
| player_profile                          | 대표 선수의 검토된 표시명·생년·경력 시즌 범위다. 같은 시점의 player_context는 원래 생년이 없을 때 이 값을 사용한다.                                                                           |
| player_career_club                      | 검토한 구단 표기와 합류일을 순서대로 보존한다. 처음 기록된 구단의 합류일은 미상이다. 과거 구단 이름으로 현재 팀을 추정하지 않는다.                                                            |
| registration_season, registration_stint | 채택한 등록 판본과 등록·소속 기간을 보존한다. valid_from을 포함하고 valid_to를 제외한다. 자료 경계가 잘린 경우 좌우 플래그를 함께 본다.                                                       |

같은 날 복수 팀이 확인되어 순서를 알 수 없으면 해당 선수·시즌을 팀별·일자별로 분리하고 순번을 비운다. 한 팀에 여러 번 속한 경우 player_season에서 단일 순번으로 단정하지 않는다. 등록 이력이 없어도 명단에 근거한 구단 관측은 제공한다.

다음은 한 스냅샷에서 시즌별 선수 타격을 합산하는 예다. 통산 집계에 소속 이력을 직접 조인하면 이적한 선수의 타격 기록이 중복될 수 있다. 각 경기의 실제 팀은 game_team을 같은 side로 연결해 조회한다.

```sql
SELECT l.canonical_id, g.season, sum(b.plate_appearances) AS pa,
       sum(b.hits) AS hits, sum(b.home_runs) AS hr
FROM analysis_v1.snapshot_member m
JOIN analysis_v1.game g USING(dataset_id,unit_id,revision)
JOIN analysis_v1.batting_line b USING(dataset_id,unit_id,revision)
JOIN analysis_v1.identity_link l
  ON l.dataset_id=m.dataset_id AND l.snapshot_id=m.snapshot_id
 AND l.entity_kind='player' AND l.entity_id=b.player_id
WHERE m.dataset_id=$1 AND m.snapshot_id=$2
GROUP BY l.canonical_id,g.season;
```

다음 단계에서 [분석 기준표](game-reference.md)를 연결할 수 있다.
