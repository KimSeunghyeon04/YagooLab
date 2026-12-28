import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { openSeason, getSnapshot, type Member } from "../src/season.ts";
import { analyze, check, fingerprint } from "../src/facts.ts";
import { archive, seasonDataset, mapSeason } from "../src/retrosheet.ts";
import { sequences } from "../src/sequence.ts";
import { roles, hash, manifest } from "../src/analysis-profile.ts";

const [file, dir] = process.argv.slice(2);
check(file && dir, "retrosheet-common.ts 2024.zip NEW_DIRECTORY");
const pool = await openSeason();
check(pool, "Missing sealed 2024 season");
const snapshot = await getSnapshot(pool).finally(() => pool.end());
check(snapshot, "Missing snapshot");
const pending = new Map(snapshot.members.map((m) => [m.game, m]));
const date = (s: string) =>
  s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6);
type Role = (typeof roles)[number];
type Row = Record<string, string>;
const extra = z.object({
  batting: z.array(z.record(z.string(), z.string())),
  pitching: z.array(z.record(z.string(), z.string())),
  fielding: z.array(z.record(z.string(), z.string())),
});
const games = new Map<string, Map<Role, string>>();
const positions = ["", "P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];
function stat(row: Row, key: string) {
  const value = row[key];
  check(value && /^\d+$/.test(value), key + " row " + row.row);
  return Number(value);
}
function convert(raw: unknown, m: Member) {
  const { g, digest, checks } = analyze(mapSeason(raw)),
    h = g.header;
  check(
    g.extra &&
      digest === m.digest &&
      checks.length === m.checks &&
      g.plays.length === m.rows,
    h.game + " sealed comparison",
  );
  const { batting, pitching, fielding } = extra.parse(raw);
  const key = { dataset_id: seasonDataset, unit_id: h.game, revision: m.rev };
  const output = new Map<Role, string>();
  function emit(role: Role, row: object) {
    output.set(
      role,
      (output.get(role) ?? "") + JSON.stringify({ ...key, ...row }) + "\n",
    );
  }
  const pitches = new Map<
    string,
    { total: number; strikes: number; missing: boolean }
  >();
  const seq = sequences(g);
  for (const [i, p] of g.plays.entries()) {
    const o = g.extra.observations[i],
      s = seq[i];
    check(o && s && o.pn === p.pn, "play link");
    const id = p.pit + "/" + p.pitcher;
    const n = pitches.get(id) ?? { total: 0, strikes: 0, missing: false };
    if (s.actual !== null) {
      n.total += s.actual.length;
      n.strikes += s.actual.replace(/[BHIP]/g, "").length;
    } else if (!s.marker) n.missing = true;
    pitches.set(id, n);
    emit("observed_play", {
      play_number: p.pn,
      source_row: p.row,
      played_on: date(o.day),
      venue: o.site,
      inning: p.inning,
      bottom: !!p.side,
      batting_team: p.bat,
      fielding_team: p.pit,
      batter: p.batter,
      pitcher: p.pitcher,
      source_event: p.code,
      away_score: p.away,
      home_score: p.home,
      runs: p.runs,
      outs_before: p.pre,
      outs_after: p.post,
      first_before: p.b1,
      second_before: p.b2,
      third_before: p.b3,
      first_after: p.a1,
      second_after: p.a2,
      third_after: p.a3,
      pa_complete: !!p.pa,
      at_bat: !!p.ab,
      hit_bases: p.bases,
      walk: !!p.walk,
      strikeout: !!p.k,
      hit_by_pitch: !!p.hbp,
      sacrifice_fly: !!p.sf,
      errors: p.errors,
      source_sequence: o.sequence || null,
      pitch_count: o.nump,
      delivered_codes: s.actual || null,
      marker: s.marker,
      responsible_runner: o.responsible,
      left_first: o.left1,
      left_second: o.left2,
      left_third: o.left3,
    });
  }
  check(
    [...pitches.values()].reduce((t, n) => t + n.total, 0) === m.pitches,
    "pitch count " + h.game,
  );
  emit("game", {
    season: h.season,
    official_date: date(h.day),
    status: "final",
    completion_date: date(g.extra.schedule.resume ?? h.day),
    scheduled_start: null,
    actual_start: null,
    doubleheader_no: h.number || 1,
    scheduled_innings: 9,
    stadium_label: h.site,
    end_reason: m.walkoff ? "walk_off" : "third_out",
    normal_end: true,
    final_state_id: null,
  });
  for (const side of ["away", "home"] as const) {
    const team = h[side];
    emit("game_team", {
      side,
      team_id: team,
      display_name: team,
      final_runs: side === "away" ? h.awayRuns : h.homeRuns,
    });
    for (const { player, name } of g.people
      .filter((a) => a.team === team)
      .sort((a, b) =>
        Buffer.compare(Buffer.from(a.player), Buffer.from(b.player)),
      )) {
      const k = { side, player_id: player };
      const match = (r: Row) => r.team === team && r.id === player;
      const b = batting.find(match),
        p = pitching.find(match);
      check(b || p, "Unknown player");
      emit("participant", {
        ...k,
        display_name: name,
        roster_order: null,
        starter: b?.b_seq === "1" || p?.p_gs === "1",
        batting_order: b?.b_lp ? stat(b, "b_lp") : null,
        appeared: true,
      });
      const pos = fielding
        .filter(match)
        .map((r) => positions[stat(r, "d_pos")]);
      if (b?.dh === "1") pos.unshift("DH");
      for (const [position_order, field_position] of [
        ...new Set(pos),
      ].entries()) {
        check(field_position, "position");
        emit("roster_position", { ...k, position_order, field_position });
      }
      if (b?.b_lp) {
        const n = (s: string) => stat(b, "b_" + s);
        emit("batting_line", {
          ...k,
          plate_appearances: n("pa"),
          at_bats: n("ab"),
          runs: n("r"),
          hits: n("h"),
          doubles: n("d"),
          triples: n("t"),
          home_runs: n("hr"),
          runs_batted_in: n("rbi"),
          walks: n("w"),
          intentional_walks: n("iw"),
          hit_by_pitch: n("hbp"),
          strikeouts: n("k"),
          sacrifice_bunts: n("sh"),
          sacrifice_flies: n("sf"),
        });
        emit("running_line", {
          ...k,
          advances: null,
          extra_bases_taken: null,
          runs: n("r"),
          stolen_bases: n("sb"),
          caught_stealing: n("cs"),
          pickoffs: null,
        });
      }
      if (p) {
        const n = (s: string) => stat(p, "p_" + s),
          count = pitches.get(team + "/" + player);
        emit("pitching_line", {
          ...k,
          batters_faced: n("bfp"),
          outs_recorded: n("ipouts"),
          hits: n("h"),
          runs: n("r"),
          earned_runs: n("er"),
          walks: n("w"),
          intentional_walks: n("iw"),
          hit_by_pitch: n("hbp"),
          strikeouts: n("k"),
          pitches: count && !count.missing ? count.total : null,
          strikes: count && !count.missing ? count.strikes : null,
          home_runs_allowed: n("hr"),
        });
      }
    }
  }
  emit("origin", {
    source_unit_id: h.game,
    source_document_hash: digest,
    source_projection_hash: fingerprint([...output]),
    source_bundle_hash: archive,
    competition: h.competition,
    classification_hash: null,
  });
  games.set(h.game, output);
}
const child = spawn(
  process.platform === "win32" ? "python" : "python3",
  ["-B", "scripts/season.py", file],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
);
const exit = once(child, "close");
try {
  for await (const line of createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  })) {
    const raw: unknown = JSON.parse(line),
      gid = z
        .object({ gameinfo: z.array(z.object({ gid: z.string() })) })
        .parse(raw).gameinfo[0]?.gid;
    check(gid, "game");
    const m = pending.get(gid);
    check(m, "unexpected game " + gid);
    pending.delete(gid);
    if (m.rev > 0) convert(raw, m);
  }
  check((await exit)[0] === 0 && !pending.size, "incomplete release");
} finally {
  if (child.exitCode === null) child.kill();
}
mkdirSync(dir);
const ids = [...games.keys()].sort();
const files = roles.map((role) => {
  const data = ids.map((id) => games.get(id)?.get(role) ?? "").join("");
  writeFileSync(join(dir, role + ".jsonl"), data);
  return {
    role,
    row_count: data.match(/\n/g)?.length ?? 0,
    content_hash: hash(data),
  };
});
const excluded = snapshot.members
  .filter((m) => !m.rev)
  .map(({ game, reason }) => ({ game, reason }));
const body = {
  contract_version: "analysis_v1",
  profile: "game-base/1",
  dataset_id: seasonDataset,
  league_id: "MLB",
  namespace: "retrosheet",
  source_kind: "retrosheet",
  provider_version: archive,
  adapter_version: "retro-observed-1",
  synthetic: false,
  publication_policy: "local-only",
  notice:
    "The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.",
  scope_text: JSON.stringify({
    season: 2024,
    competition: "regular",
    excluded,
  }),
  files,
};
writeFileSync(
  join(dir, "manifest.json"),
  JSON.stringify({
    ...body,
    release_id: hash(JSON.stringify(body)),
    acquired_at: statSync(file).mtime.toISOString(),
  }) + "\n",
);
console.log(manifest(dir).m);
