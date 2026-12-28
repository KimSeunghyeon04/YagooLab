const pitchLabels: Readonly<Record<string, string>> = {
  ball: "볼",
  called_strike: "스트라이크",
  swinging_strike: "헛스윙",
  foul: "파울",
  foul_bunt: "번트 파울",
  foul_tip: "파울팁",
  in_play: "타격",
  hit_by_pitch: "몸에 맞는 공",
  automatic_ball: "자동 볼",
  automatic_strike: "자동 스트라이크",
  no_pitch: "투구 무효",
};

const resultLabels: Readonly<Record<string, string>> = {
  single: "안타",
  double: "2루타",
  triple: "3루타",
  home_run: "홈런",
  walk: "볼넷",
  intentional_walk: "고의4구",
  hit_by_pitch: "몸에 맞는 공",
  strikeout: "삼진",
  field_out: "아웃",
  sacrifice_bunt: "희생번트",
  sacrifice_fly: "희생플라이",
  fielder_choice: "야수선택으로 출루",
  reached_on_error: "실책으로 출루",
  interference: "방해로 출루",
  double_play: "병살타",
  triple_play: "삼중살",
  other: "기타 결과",
};

export function pitchCallLabel(call: string): string {
  return pitchLabels[call] ?? call;
}

export function plateResultLabel(result: string | null): string {
  return result === null ? "결과 미상" : (resultLabels[result] ?? result);
}
