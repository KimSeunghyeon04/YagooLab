# 경기 흐름 확장 · game-flow/1

[기본 기록](analysis-db.md)을 적재한 PostgreSQL 16 DB에 경기 단위의 상세 기록을 추가한다. 앱 화면의 데이터 원본은 이 명령으로 바뀌지 않는다.

다음 단계인 [투구·트래킹 수입](game-pitch.md)은 이 단계에서 발급한 스냅샷이 필요하다.

## 적재

기본 수입기가 출력한 스냅샷 ID와 **같은 원천 판본 전체**에서 만든 상세 묶음이 필요하다. 연결 변수는 기본 기록 명령과 같다. 자료와 소유자 키는 공개 작업본 밖에 둔다.

```powershell
$dir = 'D:/private/game-flow'
$base = '기본 기록 수입 시 받은 snapshot_id'
corepack pnpm analysis:flow stage $dir
corepack pnpm analysis:flow import $dir $base
corepack pnpm analysis:flow verify $dir $base
```

- stage는 릴리스 지문에서 만든 전용 스키마에 각 관계를 적재한다. 원본 바이트 수집과 PostgreSQL의 자료형 변환 후 재직렬화 결과를 검사한다. 실패 시 성공한 관계는 재사용할 수 있다. 기존 자료와 공개 포인터는 이 단계에서 유지된다.
- import는 원천 문서·투영 지문과 원천 판본을 기존 구성의 모든 경기에 대조한다. 대회 구분과 기본 기록은 기존 판본에서 가져온다. 처음에는 [스키마 확장](../database/analysis-flow.sql)도 같은 트랜잭션에 포함한다. 최초 설치 시 스키마 잠금으로 조회가 대기할 수 있다. 자료가 바뀌면 변경한 경기만 새 내부 판본으로 지정한다. 실패하면 공개 변경을 롤백한다.
- verify와 동일 목록 재수입에는 최초에 전달한 **기본 기록** 스냅샷 ID를 그대로 쓴다. 이전 상세 스냅샷을 다시 검사해도 현재를 되돌리지 않는다. 신규 정정은 기본 기록과 상세 묶음을 새로 공급한다.
- 이 단계는 완전하고 적용된 경기 흐름을 위한 프로필이다. 상태 연결이 끊기거나 미적용 플레이가 있는 입력을 임의로 채우지 않는다. 기록만 있는 자료는 game-base/1에 둔다. 추적·개별 투구 판정과 보조자료는 별도 단계다.

## 파일 계약

UTF-8 JSONL, 각 행은 공백 없는 PostgreSQL row_to_json과 같은 표기 및 키 순서로 LF 하나로 끝난다. NFC 문자열, 원자값과 명시적 null만 허용한다. 각 파일은 unit_id 바이트 순, 같은 경기에서는 나머지 PK 순으로 정렬한다. 배열은 manifest의 files에만 쓴다. 원천 자료의 재배포 권한을 검사하는 도구가 아니므로 모든 결과는 local-only다.

manifest.json은 contract_version(analysis_v1), profile(game-flow/1), dataset_id, provider_version, adapter_version, publication_policy(local-only), files, release_id, acquired_at 순으로 한 줄을 쓴다. files와 release_id, 시각의 형식은 [기본 기록](analysis-db.md)과 같다. 모든 파일은 필수이며 0행도 빈 파일로 둔다.

| 순서 | 파일 이름에서 .jsonl을 제외한 부분   | 범위                                                                                                |
| ---- | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 1    | origin                               | dataset_id, unit_id, revision, source_document_hash, source_projection_hash, final_state_id 순서다. |
| 2–3  | game_state, occupied_base            | 모든 전후 상태 및 최종 상태와 점유 루별 책임.                                                       |
| 4–6  | play, play_event, substitution       | 원자적 플레이, 사건 순서와 교체 정보.                                                               |
| 7–9  | plate_appearance, pa_event, movement | 타석 시작·종료, 사건 순서와 실제 투구 번호, 타자·기존 주자의 이동 및 판정.                          |

origin 이외의 열은 [읽기 계약](../database/analysis-v1.sql)의 순서를 그대로 쓴다. 첫 세 열은 origin과 일치해야 한다. 공개 뷰는 저장 파티션의 원천 revision을 봉인된 내부 revision으로 바꾼다. 원천 저장 스키마와 flow_store에는 분석용 계정 권한을 주지 않는다. 공급 시점에 그래프 참조를 검사하고 게시 후 파티션을 불변으로 보호한다. 원천 지문이 같아도 이전 기본 판본에 상세 행을 뒤늦게 삽입하지 않는다.

## 조회 예시

다음은 미완료 타석까지 포함해 시작 전 상태와 종료 사유를 한 번씩 조회한다. 한 플레이에 연결된 사건과 이동을 함께 곱해서 집계하지 않는다. 집계할 때에는 counts_as_pa, counts_as_ab, counts_as_bf를 각각 적용한다.

```sql
SELECT a.pa_seq, a.start_batter_id, a.batter_id, a.pitcher_id,
       st.outs, st.base_mask, a.result, a.completed, a.termination_reason,
       a.actual_pitch_count, a.counts_as_pa, a.counts_as_ab, a.counts_as_bf
FROM analysis_v1.snapshot_member m
JOIN analysis_v1.plate_appearance a USING (dataset_id,unit_id,revision)
JOIN analysis_v1.game_state st
  ON (st.dataset_id,st.unit_id,st.revision,st.state_id)
   = (a.dataset_id,a.unit_id,a.revision,a.start_state_id)
WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND m.unit_id=$3
ORDER BY a.pa_seq;
```

이 단계에서는 play_event의 pitch 종류와 pa_event의 실제 투구 번호까지만 사용할 수 있다. pitch를 공급하기 전에는 last_pitch_id와 terminal_pitch_id를 비운다. 경기 날짜를 개별 사건의 발생 시각으로 쓰지 않는다.
