import { Game } from "../src/facts.ts";
export function synthetic() {
  const header = {
    dataset: "training",
    game: "sample",
    league: "MLB",
    season: 2024,
    competition: "regular",
    source: "synthetic",
    policy: "shareable",
    rules: "regular-nine-v1",
    adapter: "test",
    release: "0".repeat(64),
    day: "20240501",
    site: "test",
    number: 0,
    away: "A",
    home: "B",
    awayRuns: 1,
    homeRuns: 0,
    row: 2,
  };
  const people = ["A", "B"].map((team, i) => ({
    team,
    player: team,
    name: team,
    row: i + 2,
  }));
  const plays = [];
  for (let half = 0; half < 18; half++)
    for (let out = half === 0 ? -1 : 0; out < 3; out++) {
      const bat = half % 2 ? "B" : "A",
        pit = half % 2 ? "A" : "B",
        hr = out < 0;
      plays.push({
        pn: plays.length + 1,
        row: plays.length + 2,
        inning: 1 + Math.floor(half / 2),
        side: half % 2,
        bat,
        pit,
        batter: bat,
        pitcher: pit,
        code: hr ? "HR" : "K",
        away: hr ? 0 : 1,
        home: 0,
        runs: hr ? 1 : 0,
        pre: Math.max(out, 0),
        post: out + 1,
        b1: null,
        b2: null,
        b3: null,
        a1: null,
        a2: null,
        a3: null,
        pa: 1,
        ab: 1,
        bases: hr ? 4 : 0,
        walk: 0,
        k: hr ? 0 : 1,
        hbp: 0,
        sf: 0,
        errors: 0,
      });
    }
  const references = [];
  for (const team of ["A", "B"]) {
    const hit = team === "A" ? 1 : 0,
      stats = {
        plateAppearances: 27 + hit,
        atBats: 27 + hit,
        hits: hit,
        walks: 0,
        strikeouts: 27,
      };
    for (const [kind, fields] of Object.entries({
      teamstats: { ...stats, runs: hit, errors: 0 },
      batting: {
        ...stats,
        doubles: 0,
        triples: 0,
        homeRuns: hit,
        sacrificeFlies: 0,
        hitByPitch: 0,
      },
      pitching: { bf: 28 - hit, outs: 27 },
    })) {
      for (const [field, expected] of Object.entries(fields))
        references.push({
          team,
          kind,
          field,
          player: kind === "teamstats" ? null : team,
          row: hit ? 2 : 3,
          expected,
        });
    }
  }
  return Game.parse({ header, people, plays, references });
}
