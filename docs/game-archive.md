# 과거 판본의 종료 정보와 원천 검증 · game-archive/1

[판본 이력](game-history.md)과 [대조 원본](game-original.md)을 먼저 게시한다. [경기 일정](game-calendar.md)과 [원천 검증](game-audit.md)의 변환 규칙을 이전 판본에도 적용한다.

```powershell
$dir = 'D:/private/game-archive'
$prior = '원본 대조 단계의 주 스냅샷 ID'
corepack pnpm analysis:archive import $dir $prior
corepack pnpm analysis:archive verify $dir $prior
```

## 자료와 검증

- manifest.json에 archive.json의 SHA-256을 기록한다. games에는 현재 경기별 unit_id, revision, document_hash, projection_hash를 넣는다. layers에는 과거 원천 번호 revision과 해당 dataset_id, calendar 및 audit 묶음의 release_id를 넣는다. 하위 경로는 번호별 calendar와 audit 디렉터리다. 과거 기록이 없는 자료 집합은 빈 layers를 쓴다.
- [게시 코드](../src/archive-publish.ts)는 원본 스냅샷이 고정한 경기 목록과 모든 과거 판본을 대조한다. 각 판본의 경기·원문 묶음과 연결된 신장·투타·트래킹, 원천 검증 건수와 사건 위치를 검사한다. 다른 경기에서 채택한 신장은 주 자료에 보관한 같은 시즌의 관측 원본까지 확인한다.
- 과거 자료 집합의 경기 정보와 원천 검증, 주 자료 집합의 이력 연결과 포인터를 한 트랜잭션으로 게시한다. 실패 시 준비 테이블은 남을 수 있다. 검증을 마친 스냅샷은 유지한다. 같은 입력을 다시 수입하면 기존 결과를 검증한다.

## 조회

[edition_context](../database/analysis-archive.sql)는 주 dataset_id, snapshot_id, unit_id, source_revision별로 한 행이다. is_current로 현재와 과거를 구분한다. 경기별 종료·검증 결과는 원천 판본에 속한다. supplement_basis의 adopted_snapshot은 연결한 일정·분류와 보조자료의 채택 기준을 뜻한다. 실제 경기 당시의 가용 시점은 보장하지 않는다.

- 선수와 팀의 identity_link, 소속 이력은 주 자료의 dataset_id와 snapshot_id로 조회한다. edition_reference는 같은 시즌·대회의 채택 기준표를 연결한다. 기준이 없으면 다른 대회의 값을 사용하지 않는다.
- 판본의 game, source_run, source_issue, issue_detail, tracking_origin과 height_choice에는 facts_dataset_id, unit_id, facts_revision을 쓴다. player_origin, schedule_game, venue, rule_set 등 스냅샷에 속한 자료에는 facts_snapshot_id를 함께 쓴다.
- 경고 상세는 한 경고에 여러 행이 있을 수 있다. 경고 수는 edition_context.warning_count로 센다. 다음 예시는 한 경기의 모든 판본과 경고를 보여 준다.

```sql
SELECT c.source_revision, c.end_reason, c.end_basis, c.normal_end, c.warning_count,
       i.issue_index, i.code, i.event_id, i.message
FROM analysis_v1.edition_context c
LEFT JOIN analysis_v1.source_issue i
  ON (i.dataset_id, i.unit_id, i.revision) =
     (c.facts_dataset_id, c.unit_id, c.facts_revision)
WHERE c.dataset_id=$1 AND c.snapshot_id=$2 AND c.unit_id=$3
ORDER BY c.source_revision, i.issue_index;
```

시즌 분석 표본은 주 자료의 snapshot_member로 한정한다. 과거 자료 집합의 current_snapshot을 합산하면 정정 이력이 있는 경기가 중복된다.
