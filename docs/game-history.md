# 경기 판본과 정정·재생 자료 · game-history/1

[원천 검증](game-audit.md)을 마친 자료 집합에서 경기 원천의 판본 계보와 당시 플레이, 정정 공지, 재생 문구를 조회한다. 부가 자료가 언제부터 알려졌는지는 별도 문제다. 이력 전체를 과거 시점의 학습 입력으로 사용하지 않는다.

## 수입

[기본 설정](analysis-db.md)과 같은 전용 DB에 연결한다. 전송 자료와 백업은 로컬에서만 보관한다.

```powershell
$dir = 'D:/private/game-history'
$prior = '직전 원천 검증 스냅샷 ID'
corepack pnpm analysis:history import $dir $prior
corepack pnpm analysis:history verify $dir $prior
```

- [전송 규격](../src/history-stage.ts)은 manifest.json에 origin, game_version, relay_source의 행 수와 SHA-256, corrections.json의 SHA-256과 판본 번호별 base·flow·pitch 묶음의 release_id를 기록한다. 자세한 열과 순서는 [정정 자료 스키마](../database/analysis-history.sql)를 따른다. 사건 본문의 공백과 유니코드 표현을 유지한다.
- 예전 판본은 번호별 하위 디렉터리의 기본 기록·경기 흐름·투구 묶음으로 제공한다. 독립적인 archive- 자료 집합에서 각 단계를 검증하고 봉인한다. 각 집합에는 자체 current_snapshot이 있으므로 분석 시 반드시 주 자료 집합의 dataset_id를 지정한다. 이 집합들을 시즌 표본에 합산하지 않는다.
- [게시와 검증](../src/history-publish.ts)은 부모 판본과 문서 지문, 현재와 과거의 문서·투영·원문 묶음, 사건별 플레이·순서, 정정 적용 대상을 대조한다. 마지막 트랜잭션에서 주 자료 집합의 동일 경기 판본과 보조자료를 계승하고 이력 연결을 게시한다. 실패하면 주 자료 집합은 그대로 유지된다. 먼저 봉인한 하위 자료 집합과 준비 테이블은 재시도에 재사용한다.

## 재생

game_history의 키는 dataset_id, snapshot_id, unit_id, source_revision이다. parent_revision은 원천의 직전 판본 번호다. 각 행의 facts_dataset_id, facts_snapshot_id, unit_id, facts_revision으로 해당 기본 기록·플레이·투구와 연결한다. 원천 번호를 공통 DB의 revision으로 사용하지 않는다. 아래 쿼리에서 $1부터 $4까지는 위의 키 순서다.

```sql
SELECT e.play_seq, p.play_id, p.before_state_id, p.after_state_id,
       e.relay_order, e.event_id, e.identity_kind, e.relay_text
FROM analysis_v1.replay_event e
JOIN analysis_v1.play p
  ON (p.dataset_id,p.unit_id,p.revision,p.play_seq) =
     (e.facts_dataset_id,e.unit_id,e.facts_revision,e.play_seq)
WHERE e.dataset_id=$1 AND e.snapshot_id=$2
  AND e.unit_id=$3 AND e.source_revision=$4 AND p.applied
ORDER BY e.play_seq,e.relay_order;
```

한 플레이의 문구가 여러 개면 같은 프레임 안에 순서대로 표시한다. 이전 스냅샷의 play_event.display_text 값은 유지한다. identity_kind가 manual인 사건에는 제공자 위치를 붙이지 않는다.

## 정정

모든 조회는 같은 dataset_id와 snapshot_id에서 시작한다. 공지의 revision은 수집 판본이며 경기 판본과 구분한다.

- correction_edition과 correction_notice는 시즌·수집 판본·공지 순번으로 연결한다. 반복 수집을 포함한다. correction_participant와 correction_stat은 같은 키 아래 참여자와 항목별 변경 전후 수치를 보존한다.
- correction_assessment는 notice_id별 마지막 판정을 보존한다. correction_candidate와 correction_action은 notice_id로 연결한다. 각 case_version은 당시 검토 차수여서 마지막 판정과 다를 수 있다. active와 assessment_current, effective_status는 추출 시점의 상태다.
- correction_action은 notice_id와 action_sequence로 식별한다. 대상과 적용 결과를 구분한다. applied_game_id와 applied_revision으로 game_history를 조회하고 document_hash를 대조한다. 승인 문서와 실제 적용된 문서가 다를 수 있다. correction_target과 correction_unverified는 과거 승인 대상과 확인되지 않은 경기의 근거를 보존한다. 정정 기록이 없는 변경의 원인은 추정하지 않는다.
