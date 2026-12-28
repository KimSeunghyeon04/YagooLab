# 분석 기준표 · game-reference/1

[선수·팀 식별자와 이력](game-identity.md)까지 반영한 스냅샷에 분석 기준을 연결한다. 원본 경기 판본은 그대로 둔다. 공급자별 계수와 구장 목록은 외부 입력이며 공개 작업본에는 포함하지 않는다.

## 실행

[기본 DB](analysis-db.md)의 연결 환경에서 두 명령에 같은 부모 스냅샷 ID를 지정한다.

```powershell
$dir = 'D:/private/game-reference'
$prior = '선수·팀 식별자 수입 때 받은 snapshot_id'
corepack pnpm analysis:reference import $dir $prior
corepack pnpm analysis:reference verify $dir $prior
```

입력은 [보완자료 manifest](../src/supplement.ts)와 [reference.json 계약](../src/reference.ts)을 따른다. games는 원경기 ID·판본·문서 및 투영 해시·연도·공식일·경기 종류·분류 해시를 포함한다. references의 한 항목은 season, competition, kind, method_version, values로 구성된다. 이 버전에서는 시즌 전체에 적용되는 한 가지 방법만 같은 종류와 범위에 등록할 수 있다. 확인할 수 없는 최초 이용 시각과 별도 유효일은 NULL로 둔다.

| kind             | values의 의미                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| batting_weight   | 일반 볼넷, 사구, 단타, 2루타, 3루타, 홈런의 원 척도와 분산 추정 최소 기회                                        |
| fip_weight       | 피홈런, 볼넷과 사구, 삼진에 곱하는 부호 포함 계수. 리그 상수는 별도 계산                                         |
| zone_rule        | 방법, 반폭(ft), 신장 대비 상단과 하단 비율                                                                       |
| trajectory_rule  | 기준 구종 ID와 궤적 시작면, 홈플레이트 중앙면, 비교면(ft)                                                        |
| calibration_rule | 기준 구장, 기간, 반감기, 셀 최소 투구 수와 가중치 상한, 경기·투수 최소 수, 기준 구장을 포함하는 중복 없는 venues |

저장 시 venues는 calibration_venue로 분리한다. 스냅샷의 구장·구종과 대조하고, 같은 방법으로 채택한 신장 기반 존의 좌표가 규칙과 일치하는지 검사한다. 일치하지 않으면 전체 작업을 취소한다. 표본별 보정 추정치와 예측 모델은 이 파일로 제공하지 않는다.

## 조회

경기를 기준으로 season과 competition을 모두 맞추고, 기준표끼리는 dataset_id, snapshot_id, ref_id를 모두 사용한다. 다른 경기 종류의 계수를 대신 사용하지 않는다.

```sql
SELECT r.season, r.competition, r.method_version, r.source_hash,
       f.home_run, f.walk_or_hbp, f.strikeout
FROM analysis_v1.reference_set r
JOIN analysis_v1.fip_weight f USING (dataset_id,snapshot_id,ref_id)
WHERE r.dataset_id=$1 AND r.snapshot_id=$2
ORDER BY r.season,r.competition;
```

coverage의 reference_set은 다섯 종류를 기준으로 등록 수와 적용 가능한 수를 구분한다. 경기 구장이 비교 집합에 없으면 구장 보정을 적용 가능 수에서 뺀다. 기준이 있어도 실제 분석 표본이 부족할 수 있다. 재검증 시 기존 경기·일정·식별 이력, 참조 행과 근거, 규칙 해시 및 coverage를 다시 대조한다.

다음 단계에서 [경기별 투타·신장과 트래킹 채택 근거, 원천 검증](game-audit.md)을 연결한다.
