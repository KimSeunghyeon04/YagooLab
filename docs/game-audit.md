# 선수별 채택 근거와 원천 검증 · game-audit/1

[분석 기준표](game-reference.md)가 연결된 스냅샷에 같은 원경기 판본의 근거 자료를 추가한다. 원천 검증은 경기 단위이므로 공통 DB 내부에서 새 경기 판본을 부여한다. 원경기 ID·판본·문서·투영·원문 묶음 지문과 기존 플레이, 투구, 일정, 소속, 기준표를 유지한다.

## 실행

[기본 DB](analysis-db.md)의 연결 변수를 사용한다. 입력 파일은 비공개 경로에만 둔다. 수입, 재시도, 검증 모두 같은 부모 ID를 받는다.

```powershell
$dir = 'D:/private/game-audit'
$prior = '분석 기준표 수입 때 받은 snapshot_id'
corepack pnpm analysis:audit import $dir $prior
corepack pnpm analysis:audit verify $dir $prior
```

[전송 계약](../src/audit-stage.ts)은 manifest.json과 여덟 JSONL 파일의 열 순서, 기본키, 행 수, SHA-256을 고정한다. 각 행의 키는 dataset_id, unit_id, 원천 revision으로 시작한다. 문서·투영·원문 묶음이 부모와 일치하고 검증을 통과한 입력만 게시한다. 이전 스냅샷에서 이미 사용한 선수별 투타와 신장, 트래킹 연결 및 제외 사유를 변경할 수 없다. 변경된 원천은 해당 사실을 먼저 갱신해야 한다. 검증 실패 시 현재 포인터와 봉인 판본은 그대로 유지된다. 공개 전 대용량 파일을 적재하는 비공개 작업 테이블은 재검증과 재시도에 재사용한다.

| 원천 파일           | analysis_v1에서 읽는 내용                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------- |
| origin              | source_run에 경기별 검증 건수, 원천 해시, 투영 버전                                         |
| player_decision     | 명단 전체의 투타·신장 선택값과 채택 사유. player_context에는 해당 스냅샷의 생년을 함께 표시 |
| profile_observation | 경기별 원선언, 위치, 공급자 측에서 해석한 투타 방향, 선언 묶음 해시                         |
| height_choice       | 선택한 신장과 근거 경기·묶음·추출 버전·관측 순번·원값, 또는 공식 시즌·단위·확인일·근거 해시 |
| hand_source         | 이름과 ID가 일치하는 공식 투수 손 자료. 서로 다른 경기 선언이 있으면 공식값으로 덮지 않음   |
| tracking_origin     | 관측 키, 원본 endpoint·블록·행, 채택 투구 키, 중복 참조, 제외 사유와 비고                   |
| source_issue        | 원천 검증 경고 코드·분류·메시지·관련 사건 또는 기록·원본 위치                               |
| issue_detail        | 경고별 필드와 기대값·실제값의 형식 및 값                                                    |

## 근거 조회

선수 정보는 player_origin의 경기·선수 키와 row_hash로 추적한다. 경기 관측이나 공식 자료의 세부 행은 같은 dataset_id, unit_id, revision과 선수 ID로 찾는다. evidence는 파일별로 한 경기의 전송 행 전체를 묶는다. source_hash는 기본키 순서로 정렬한 해당 경기의 JSONL 바이트 지문이다. 개별 관측을 구분할 때는 tracking_origin의 tracking_id와 원본 위치까지 사용한다.

field_evidence의 row_hash는 관계명과 [표준 기본키](../database/analysis-v1.sql)를 순서대로 나열한 UTF-8 JSON 문자열 배열의 SHA-256이다. 공백을 넣지 않으며 정수도 십진 문자열로 변환한다. player_context에는 스냅샷 키를 넣고 tracking과 pitch_tracking에는 경기 판본 키를 사용한다. 배열은 해시 계산에만 쓰인다.

```sql
SELECT p.unit_id, p.player_id, p.height_cm, p.registered_stance, p.throwing_hand,
       f.field_name, f.value_kind, f.reason_code, e.source_hash
FROM analysis_v1.player_origin p
JOIN analysis_v1.field_evidence f USING (dataset_id,row_hash)
JOIN analysis_v1.evidence e USING (dataset_id,evidence_id)
WHERE p.dataset_id=$1 AND p.snapshot_id=$2 AND p.unit_id=$3
  AND f.relation_name='player_context';
```

validation에서 source-run은 차단 오류가 없는 검증 실행이다. source-issue/순번은 fail과 warning으로 기록한 개별 경고다. 공통 DB의 수입 검사 game-audit와 별도로 조회한다. 원천에 차단 오류가 있거나 경고 건수와 실제 목록이 다르면 게시하지 않는다.
