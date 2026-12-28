# 투구·측정 확장 · game-pitch/1

[경기 흐름](game-flow.md)이 들어간 DB에 개별 투구, 판정, 관측, 연결, 구종과 스트라이크존을 추가한다. 독립 투구 표본은 이 프로필의 대상이 아니다. 데이터와 키 파일은 공개 저장소 밖에서 관리한다.

경기 종료와 규정·구장·일정은 다음 [경기 정보 확장](game-calendar.md)에서 추가한다.

## 실행

[기본 기록](analysis-db.md)과 같은 연결 변수를 쓴다. 아래 세 명령의 `$flow`에는 동일한 경기 흐름 스냅샷 ID를 넣는다. 입력은 같은 데이터셋과 같은 원천 판본 전체를 포함해야 한다.

```powershell
$dir = 'D:/private/game-pitch'
$flow = '경기 흐름 수입 시 반환된 snapshot_id'
corepack pnpm analysis:pitch stage $dir
corepack pnpm analysis:pitch import $dir $flow
corepack pnpm analysis:pitch verify $dir $flow
```

1. stage는 파일별 행 수와 바이트 지문, PK, PostgreSQL에 저장한 뒤의 값과 열 순서를 검사한다. 부동소수점의 지수 표기가 달라진 경우 해당 경기만 같은 숫자 직렬화로 다시 확인한다. 수입이 중단된 경우 완료한 관계를 재검사해 사용할 수 있다.
2. import는 대회·기본 기록·경기 흐름의 판본을 고정하고 경기별 검증을 수행한다. 최초에는 [스키마 확장](../database/analysis-pitch.sql)도 한 트랜잭션에서 설치한다. 관계 잠금 중 기존 조회가 대기할 수 있다. 실패하면 기존 공개 시점을 유지한다.
3. verify는 이미 게시한 자료의 원천 판본과 파일 지문, 연결 관계, 노출된 행 수와 타석의 마지막·종결 투구 참조를 다시 검사한다. 같은 입력의 재수입은 현재 시점을 과거로 돌리지 않는다. 원천 정정이 발생했다면 기본 기록과 경기 흐름에서 새 기준 시점을 먼저 발급한다.

## 전송 규격

manifest는 [game-flow/1](game-flow.md)의 구조와 직렬화, 해시 규칙을 따른다. profile은 game-pitch/1이다. 파일 순서는 아래 표와 같다. 모든 파일은 필수이며 전달할 행이 없는 경우에도 빈 파일을 둔다. JSONL 한 행의 첫 세 열은 dataset_id, unit_id, revision이다. revision은 **원천**의 양의 정수다. 이후에는 [기본 스키마](../database/analysis-v1.sql)에서 그 세 열과 snapshot_id를 뺀 나머지 열을 선언 순으로 사용한다. 선택값도 null을 쓴다. 경기별로 해당 관계의 키 순서에 맞춰 정렬한다. 시각이 있는 경우 UTC ISO 밀리초를 쓴다.

| 파일                | 내용                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| origin              | 세 공통 열 다음으로 source_document_hash, source_projection_hash, season을 쓴다.                                                      |
| pitch               | 실제 투구와 비실제 판정을 모두 싣는다. play, play_event, pa_event, 전후 상태 ID는 직전 경기 흐름의 것과 일치해야 한다.                |
| tracking            | 관측 하나가 한 행이다. 측정 규격과 해결 상태를 포함한다. 관측 원키의 중복을 허용한다.                                                 |
| pitch_tracking      | 공급자가 확정한 연결만 싣는다. linked 관측 한 건과 투구 한 건이 일대일로 연결된다.                                                    |
| pitch_context       | 모든 투구에 한 행씩 제공한다. 구종·존·투타 좌우는 미상일 수 있다.                                                                     |
| strike_zone         | 선택한 존의 기준과 높이·폭을 ft로 제공한다. 같은 규칙과 신장이면 경기 안에서 공유할 수 있다.                                          |
| player_context      | 경기별 투타자와 채택한 신장·등록 타석·투수 손을 제공한다. 명단에 있는 선수와 연결한다.                                                |
| pitch_type          | 경기에서 사용한 코드의 사전이다. 같은 시점에 같은 코드를 다르게 정의할 수 없다.                                                       |
| measurement_profile | 사용한 좌표계, 단위, 변환 버전과 관측면이다. 같은 데이터셋에서 규격 ID의 정의는 불변이다.                                             |
| pa_finish           | 세 공통 열 다음으로 pa_id, last_pitch_id, terminal_pitch_id를 쓴다. 무투구 타석도 한 행을 제공한다. 투구가 없으면 두 참조는 null이다. |

투구 사실·관측·연결·타석 종결 및 측정 규격의 변경은 새 경기 판본에 반영한다. 판본 간의 동일 경기 흐름은 기존 불변 행을 공유한다. 선수 정보·구종 분류·존만 달라지면 스냅샷별 문맥을 바꿀 수 있다. 구종 사전은 스냅샷 단위로, 측정 규격은 데이터셋 단위로 중복 없이 읽힌다. 실제 적재 파티션과 pitch_store는 수입기 전용이다.

## 읽기

한 조회 안에서 동일한 스냅샷을 사용한다. 실제 투구 수는 pitch.actual로 센다. 마지막 판정 사건과 결과를 귀속할 수 있는 실제 공은 구분한다. 트래킹과 구종이 없는 투구도 전체 실제 투구 분모에 남긴다. 다음 예는 시즌·대회 필터 없이 선택한 전체 경기의 실제 투구 수, 구종 확인 수, 연결 수 및 위치·존을 확인할 수 있는 공의 수를 구한다.

```sql
SELECT count(*) AS actual_pitches,
       count(c.pitch_type_id) AS typed,
       count(l.tracking_id) AS linked,
       count(*) FILTER (WHERE z.zone_id IS NOT NULL AND t.cross_plate_x IS NOT NULL
                        AND t.cross_plate_z IS NOT NULL) AS located
FROM analysis_v1.snapshot_member m
JOIN analysis_v1.pitch p USING (dataset_id,unit_id,revision)
LEFT JOIN analysis_v1.pitch_context c USING (dataset_id,snapshot_id,unit_id,revision,pitch_id)
LEFT JOIN analysis_v1.pitch_tracking l USING (dataset_id,unit_id,revision,pitch_id)
LEFT JOIN analysis_v1.tracking t USING (dataset_id,unit_id,revision,tracking_id)
LEFT JOIN analysis_v1.strike_zone z USING (dataset_id,snapshot_id,unit_id,revision,zone_id)
WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND p.actual;
```

coverage에서 pitch와 tracking 등 관계별 관측 행 수와 실제 투구를 분모로 한 pitch_type, pitch_speed, linked_actual, zone, pitch_location의 확인 수를 구분한다. 공급자가 제공한 경기 안에서의 건수다. 좌표 방향을 확인하지 못한 측정 규격 간의 공간 비교는 허용하지 않는다.
