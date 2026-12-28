import { z } from "zod";
import { check } from "./facts.ts";
import { id, digest, unique, readSupplement } from "./supplement.ts";
const number = z.int().positive();
const season = z.strictObject({
  season: number,
  classification_hash: digest.nullable(),
  model_scope_hash: digest.nullable(),
});
const venue = z.strictObject({
  venue_id: id,
  display_name: id,
  time_zone: id.nullable(),
});
const competition = z.enum([
  "regular",
  "preseason",
  "postseason",
  "allstar",
  "other",
  "unknown",
]);
const rule = z.strictObject({
  rule_id: id,
  season: number,
  competition,
  rule_version: id,
  scheduled_innings: number,
  inning_limit: number,
  allow_draw: z.boolean(),
});
const schedule = z.strictObject({
  season: number,
  schedule_id: id,
  official_date: z.iso.date(),
  competition,
  page_hash: digest,
  source_unit_id: id,
  unit_id: id.nullable(),
});
const game = z.strictObject({
  unit_id: id,
  source_unit_id: id,
  revision: number,
  source_document_hash: digest,
  source_projection_hash: digest,
  season: number,
  official_date: z.iso.date(),
  status: id,
  scheduled_innings: number.nullable(),
  scheduled_start: z.iso.datetime({ precision: 3 }).nullable(),
  stadium_label: id.nullable(),
  competition,
  classification_hash: digest.nullable(),
  normal_end: z.boolean().nullable(),
  venue_id: id.nullable(),
  rule_id: id.nullable(),
  end_reason: id.nullable(),
  end_basis: id,
});
const body = z.strictObject({
  seasons: z.array(season).min(1),
  venues: z.array(venue),
  rules: z.array(rule),
  schedule: z.array(schedule),
  games: z.array(game).min(1),
});

export function calendar(dir: string) {
  const { m, data, manifestHash } = readSupplement(dir, "calendar");
  const input = body.parse(data);
  const years = unique(input.seasons, (r) => r.season);
  const venues = unique(input.venues, (r) => r.venue_id);
  const rules = unique(input.rules, (r) => r.rule_id);
  const games = unique(input.games, (r) => r.unit_id);
  unique(input.schedule, (r) => r.schedule_id);
  unique(
    input.schedule.filter((r) => r.unit_id !== null),
    (r) => r.unit_id,
  );
  for (const r of rules.values())
    check(
      years.has(r.season) && r.inning_limit >= r.scheduled_innings,
      "Invalid rule",
    );
  for (const g of games.values()) {
    check(
      years.get(g.season)?.classification_hash === g.classification_hash,
      "Classification version",
    );
    if (g.venue_id !== null) check(venues.has(g.venue_id), "Unknown venue");
    if (g.rule_id !== null) {
      const r = rules.get(g.rule_id);
      check(
        r &&
          r.season === g.season &&
          r.competition === g.competition &&
          r.scheduled_innings === g.scheduled_innings,
        "Incompatible rule",
      );
    }
    check(
      (g.status === "final" || (!g.normal_end && g.end_reason === null)) &&
        !(
          g.normal_end &&
          (g.end_reason === "called_game" || g.end_reason === "forfeit")
        ),
      "Inconsistent ending",
    );
  }
  const dated = new Set(
    input.games.map((g) =>
      JSON.stringify([g.season, g.official_date, g.source_unit_id]),
    ),
  );
  for (const r of input.schedule) {
    check(years.has(r.season), "Unknown schedule season");
    if (r.unit_id === null) {
      check(
        !dated.has(
          JSON.stringify([r.season, r.official_date, r.source_unit_id]),
        ),
        "Unlinked schedule match",
      );
      continue;
    }
    const g = games.get(r.unit_id);
    check(
      g &&
        g.source_unit_id === r.source_unit_id &&
        g.season === r.season &&
        g.official_date === r.official_date &&
        g.competition === r.competition,
      "Schedule link mismatch",
    );
  }
  return { m, input, manifestHash };
}
export type Calendar = ReturnType<typeof calendar>;
