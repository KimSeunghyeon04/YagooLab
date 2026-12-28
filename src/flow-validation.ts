import { names, type Flow, type Role } from "./flow-stage.ts";
import { check } from "./facts.ts";
import {
  inspectDetails,
  type Row,
  index,
  key,
  num,
  ordered,
} from "./detail-validation.ts";
type Game = Record<Role, Row[]>;
function side(r: Row) {
  num(r, "inning", 1);
  check(
    (r.half === "top" && r.batting_side === "away") ||
      (r.half === "bottom" && r.batting_side === "home"),
    "Batting side",
  );
}
export function validateGame(g: Game) {
  const origin = g.origin[0];
  if (!origin || g.origin.length !== 1 || !g.play.length)
    throw Error("Missing game");
  key(origin, "dataset_id");
  key(origin, "unit_id");
  const revision = num(origin, "revision", 1);
  for (const role of names)
    for (const r of g[role])
      check(
        r.revision === revision &&
          r.unit_id === origin.unit_id &&
          r.dataset_id === origin.dataset_id,
        "Cross-revision link",
      );
  const state = index(g.game_state, "state_id"),
    play = index(g.play, "play_id"),
    event = index(g.play_event, "event_id"),
    pa = index(g.plate_appearance, "pa_id");
  index(g.substitution, "event_id");
  index(g.movement, "movement_id");
  const mask = new Map<string, number>(),
    runners = new Set<string>();
  for (const b of g.occupied_base) {
    const id = key(b, "state_id"),
      bit = 1 << (num(b, "base_no", 1, 3) - 1),
      prev = mask.get(id) ?? 0;
    state(id);
    check(!(prev & bit), "Duplicate base");
    mask.set(id, prev | bit);
    if (b.runner_id !== null) {
      const pair = JSON.stringify([id, key(b, "runner_id")]);
      check(!runners.has(pair), "Repeated runner");
      runners.add(pair);
    }
  }
  for (const r of g.game_state) {
    num(r, "inning");
    check(
      ["top", "bottom"].includes(key(r, "half")) &&
        typeof r.half_active === "boolean",
      "State inning",
    );
    num(r, "outs", 0, 3);
    num(r, "balls", 0, 4);
    num(r, "strikes", 0, 3);
    num(r, "away_score");
    num(r, "home_score");
    check(
      (mask.get(key(r, "state_id")) ?? 0) === num(r, "base_mask", 0, 7),
      "Base mask",
    );
    if (r.active_pa_id !== null) pa(r.active_pa_id);
  }
  let last: Row | undefined;
  const used = new Set<string>();
  for (const p of ordered(g.play, "play_seq")) {
    side(p);
    num(p, "play_seq");
    key(p, "kind");
    const before = state(p.before_state_id),
      after = state(p.after_state_id);
    check(!last || last === before, "Broken state chain");
    last = after;
    used.add(key(before, "state_id"));
    used.add(key(after, "state_id"));
    const away = num(after, "away_score") - num(before, "away_score"),
      home = num(after, "home_score") - num(before, "home_score");
    check(
      p.applied === true &&
        away + home === num(p, "runs_scored") &&
        (p.half === "top" ? home : away) === 0,
      "Invalid play score",
    );
  }
  const final = state(origin.final_state_id);
  used.add(key(final, "state_id"));
  check(
    used.size === g.game_state.length &&
      last?.home_score === final.home_score &&
      last?.away_score === final.away_score,
    "Final state",
  );
  const links = new Map<Row, number>();
  let subCount = 0;
  for (const e of ordered(g.play_event, "event_seq")) {
    key(e, "kind");
    num(e, "event_seq");
    const p = play(e.play_id);
    const prev = links.get(p) ?? -1;
    check(num(e, "relay_order") > prev, "Relay order");
    links.set(p, num(e, "relay_order"));
    if (e.kind === "substitution") subCount++;
  }
  check(
    links.size === g.play.length && subCount === g.substitution.length,
    "Missing event",
  );
  const people = new Set<string>();
  function member(s: Row[string] | undefined, id: Row[string] | undefined) {
    if (id !== null) {
      if (typeof id !== "string") throw Error("Missing player");
      people.add(JSON.stringify([s, id]));
    }
  }
  for (const sub of g.substitution) {
    check(
      event(sub.event_id).kind === "substitution" &&
        ["away", "home"].includes(key(sub, "side")) &&
        ["pitcher", "batter", "runner", "fielder"].includes(key(sub, "role")),
      "Substitution",
    );
    member(sub.side, sub.incoming_player_id);
    member(sub.side, sub.outgoing_player_id);
  }
  const members = new Map<Row, Row[]>();
  for (const e of g.pa_event) {
    const a = pa(e.pa_id),
      list = members.get(a) ?? [];
    list.push(e);
    members.set(a, list);
  }
  const totals = {
    away: { pa: 0, ab: 0, bf: 0, pitches: 0 },
    home: { pa: 0, ab: 0, bf: 0, pitches: 0 },
  };
  for (const a of ordered(g.plate_appearance, "pa_seq")) {
    side(a);
    num(a, "pa_seq");
    check(
      [a.counts_as_pa, a.counts_as_ab, a.counts_as_bf].every(
        (v) => typeof v === "boolean",
      ),
      "Official flags",
    );
    const start = event(a.start_event_id),
      end = a.end_event_id === null ? null : event(a.end_event_id);
    check(
      start.kind === "batter_start" &&
        start.play_id === a.start_play_id &&
        play(start.play_id).before_state_id === a.start_state_id &&
        a.boundary === (end ? "both" : "start_only") &&
        (end?.play_id ?? null) === a.end_play_id,
      "PA boundary",
    );
    check(
      a.completed === true
        ? !!end &&
            a.result !== null &&
            play(end.play_id).kind === "plate_result"
        : a.completed === false &&
            a.counts_as_ab === false &&
            a.counts_as_pa === false &&
            a.counts_as_bf === false &&
            a.result === null,
      "PA credit",
    );
    check(
      a.last_pitch_id === null && a.terminal_pitch_id === null,
      "Unresolved pitch reference",
    );
    const offense = a.batting_side === "away" ? "away" : "home",
      defense = offense === "away" ? "home" : "away";
    member(offense, a.batter_id);
    member(offense, a.start_batter_id);
    member(defense, a.pitcher_id);
    member(defense, a.start_pitcher_id);
    let prev = -1,
      actual = 0,
      pitches = 0;
    const list = ordered(members.get(a) ?? [], "event_no");
    for (const m of list) {
      num(m, "event_no");
      const e = event(m.event_id);
      check(num(e, "event_seq") > prev, "PA event order");
      prev = num(e, "event_seq");
      check(
        m.pitch_event_no === (e.kind === "pitch" ? ++pitches : null),
        "Pitch event order",
      );
      if (m.actual_pitch_no !== null)
        check(
          e.kind === "pitch" && m.actual_pitch_no === ++actual,
          "Actual pitch order",
        );
    }
    check(num(a, "actual_pitch_count") === actual, "PA actual count");
    totals[offense].pa += Number(a.counts_as_pa);
    totals[offense].ab += Number(a.counts_as_ab);
    totals[defense].bf += Number(a.counts_as_bf);
    totals[defense].pitches += actual;
  }
  const moves = new Set<string>();
  for (const m of g.movement) {
    const p = play(m.play_id),
      e = event(m.event_id);
    const k = JSON.stringify([p.play_id, num(m, "move_seq")]);
    check(!moves.has(k) && e.play_id === m.play_id, "Movement reference");
    moves.add(k);
    num(m, "from_base", 0, 3);
    num(m, "to_base", 1, 4);
    check(["out", "safe", "scored"].includes(key(m, "outcome")), "Movement");
    check(
      m.derived === true
        ? e.kind === "plate_result" && m.from_base === 0
        : m.derived === false && e.kind === "runner_advance",
      "Movement evidence",
    );
    if (m.context_kind === "plate_result") {
      const r = event(m.plate_result_event_id);
      check(
        r.kind === "plate_result" && r.play_id === p.play_id,
        "Plate result link",
      );
    } else
      check(
        m.context_kind === "independent" &&
          m.plate_result_event_id === null &&
          !!m.reason,
        "Independent movement",
      );
    if (m.steal_ruling !== null)
      check(
        ["stolen_base", "caught_stealing", "defensive_indifference"].includes(
          key(m, "steal_ruling"),
        ),
        "Steal ruling",
      );
    member(p.batting_side, m.runner_id);
  }
  return {
    id: origin.unit_id,
    revision,
    home: final.home_score,
    away: final.away_score,
    totals,
    people: [...people].map((x) => JSON.parse(x)),
  };
}
export function inspect(dir: string, m: Flow) {
  return inspectDetails(dir, m, names, validateGame);
}
