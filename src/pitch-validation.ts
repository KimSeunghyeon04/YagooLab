import { check } from "./facts.ts";
import { names, type PitchBundle, type Role } from "./pitch-stage.ts";
import {
  inspectDetails,
  type Row,
  key,
  num,
  index,
  ordered,
} from "./detail-validation.ts";
import { fingerprint } from "./analysis-profile.ts";

const nonActual = new Set(["automatic_ball", "automatic_strike", "no_pitch"]);
const calls = new Set([
  "ball",
  "called_strike",
  "swinging_strike",
  "foul",
  "foul_bunt",
  "foul_tip",
  "in_play",
  "hit_by_pitch",
  ...nonActual,
]);
const flags = [
  "ball",
  "strike",
  "called_strike",
  "swing",
  "whiff",
  "foul",
  "in_play",
  "csw",
];
const coordinates = [
  "x0",
  "y0",
  "z0",
  "vx0",
  "vy0",
  "vz0",
  "ax",
  "ay",
  "az",
  "cross_plate_x",
  "cross_plate_y",
  "cross_plate_z",
  "source_zone_top",
  "source_zone_bottom",
];
function real(row: Row, k: string) {
  const value = row[k];
  if (typeof value !== "number" || !Number.isFinite(value))
    throw Error("Non-finite " + k);
  return value;
}
export function validatePitches(g: Record<Role, Row[]>) {
  const o = g.origin[0];
  if (!o || g.origin.length !== 1 || !g.pitch.length)
    throw Error("Missing game");
  const revision = num(o, "revision", 1);
  for (const r of names)
    for (const row of g[r])
      check(
        row.dataset_id === o.dataset_id &&
          row.unit_id === o.unit_id &&
          row.revision === revision,
        "Cross-revision reference",
      );
  const pitch = index(g.pitch, "pitch_id"),
    context = index(g.pitch_context, "pitch_id"),
    player = index(g.player_context, "player_id"),
    zone = index(g.strike_zone, "zone_id"),
    type = index(g.pitch_type, "pitch_type_id"),
    profile = index(g.measurement_profile, "profile_id"),
    tracking = index(g.tracking, "tracking_id"),
    finish = index(g.pa_finish, "pa_id");
  check(g.pitch.length === g.pitch_context.length, "Context count");
  for (const r of g.measurement_profile) {
    for (const k of [
      "method",
      "x_axis",
      "y_axis",
      "z_axis",
      "origin",
      "length_unit",
      "velocity_unit",
      "acceleration_unit",
      "transform_version",
    ])
      key(r, k);
  }
  for (const z of g.strike_zone) {
    key(z, "method");
    check(
      real(z, "top_ft") > real(z, "bottom_ft") &&
        real(z, "half_width_ft") > 0 &&
        z.rule_id === null,
      "Zone limits",
    );
  }
  for (const r of g.pitch_type) {
    key(r, "display_name");
    key(r, "mapping_version");
  }
  const links = new Map<string, string>();
  index(g.pitch_tracking, "pitch_id");
  for (const l of g.pitch_tracking) {
    const p = key(l, "pitch_id"),
      t = key(l, "tracking_id");
    pitch(p);
    check(
      !links.has(t) && tracking(t).resolution === "linked",
      "Ambiguous tracking link",
    );
    links.set(t, p);
  }
  for (const t of g.tracking) {
    profile(t.profile_id);
    const linked = links.has(key(t, "tracking_id"));
    check(
      ["linked", "unlinked", "ambiguous", "duplicate", "excluded"].includes(
        key(t, "resolution"),
      ) && linked === (t.resolution === "linked"),
      "Observation status",
    );
    if (t.canonical_tracking_id !== null)
      check(tracking(t.canonical_tracking_id) !== t, "Observation self-link");
    for (const k of coordinates) if (t[k] !== null) real(t, k);
  }
  const last = new Map<string, Row>(),
    actualCounts = new Map<string, number>();
  const metrics = {
    actual: 0,
    typed: 0,
    speed: 0,
    zones: 0,
    tracked: 0,
    located: 0,
  };
  const tracked = new Set(links.values());
  for (const p of ordered(g.pitch, "pitch_seq")) {
    const id = key(p, "pitch_id"),
      a = key(p, "pa_id"),
      call = key(p, "pitch_call");
    num(p, "pitch_seq");
    num(p, "inning", 1);
    key(p, "event_id");
    key(p, "play_id");
    key(p, "before_state_id");
    key(p, "after_state_id");
    check(
      (p.half === "top" && p.batting_side === "away") ||
        (p.half === "bottom" && p.batting_side === "home"),
      "Pitch side",
    );
    check(
      calls.has(call) && p.actual === !nonActual.has(call),
      "Pitch call / actual",
    );
    check(
      flags.every((k) => typeof p[k] === "boolean") &&
        (!p.whiff || p.swing) &&
        (!p.called_strike || p.strike) &&
        p.csw === (p.whiff || p.called_strike),
      "Pitch flags",
    );
    if (p.speed_kph !== null) check(real(p, "speed_kph") > 0, "Speed");
    if (p.batter_id !== null) player(p.batter_id);
    if (p.pitcher_id !== null) player(p.pitcher_id);
    finish(a);
    const before = last.get(a);
    check(
      num(p, "pitch_event_no", 1) ===
        (before ? num(before, "pitch_event_no") + 1 : 1),
      "Event order",
    );
    last.set(a, p);
    const ctx = context(id);
    if (ctx.pitch_type_id !== null)
      check(
        type(ctx.pitch_type_id).mapping_version === ctx.type_map_version,
        "Type map",
      );
    if (ctx.zone_id !== null) {
      const z = zone(ctx.zone_id);
      check(
        p.actual === true &&
          (z.height_cm === null ||
            z.height_cm === player(p.batter_id).height_cm),
        "Batter zone",
      );
    }
    if (p.actual) {
      const n = (actualCounts.get(a) ?? 0) + 1;
      check(n === p.actual_pitch_no, "Actual order");
      actualCounts.set(a, n);
      metrics.actual++;
      metrics.typed += Number(ctx.pitch_type_id !== null);
      metrics.speed += Number(p.speed_kph !== null);
      metrics.zones += Number(ctx.zone_id !== null);
      metrics.tracked += Number(tracked.has(id));
    } else check(p.actual_pitch_no === null, "Non-actual number");
  }
  for (const [t, id] of links) {
    const obs = tracking(t);
    if (
      pitch(id).actual &&
      context(id).zone_id !== null &&
      obs.cross_plate_x !== null &&
      obs.cross_plate_z !== null
    )
      metrics.located++;
  }
  for (const a of g.pa_finish) {
    const r = last.get(key(a, "pa_id"));
    check(a.last_pitch_id === (r?.pitch_id ?? null), "Last pitch");
    if (a.terminal_pitch_id !== null)
      check(
        r?.actual === true && a.terminal_pitch_id === r.pitch_id,
        "Terminal pitch",
      );
  }
  return { id: o.unit_id, metrics };
}
export async function inspectPitch(dir: string, m: PitchBundle) {
  const rows = await inspectDetails(dir, m, names, validatePitches);
  return rows.map((r) => ({
    ...r,
    detail: fingerprint([
      "pitch-facts/1",
      m.adapter_version,
      m.provider_version,
      r.items.origin,
      r.items.pitch,
      r.items.tracking ?? null,
      r.items.pitch_tracking ?? null,
      r.items.pa_finish,
      r.items.measurement_profile,
    ]),
  }));
}
