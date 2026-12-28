import { z } from "zod";
import { check } from "./facts.ts";
import { sourceGame } from "./snapshot-inherit.ts";
import { id, unique, readSupplement } from "./supplement.ts";

const count = z.int().positive(),
  positive = z.number().positive();
const scope = { season: count, competition: id, method_version: id };
const reference = z.discriminatedUnion("kind", [
  z.strictObject({
    ...scope,
    kind: z.literal("batting_weight"),
    values: z.strictObject({
      walk: z.number(),
      hit_by_pitch: z.number(),
      single: z.number(),
      double_hit: z.number(),
      triple_hit: z.number(),
      home_run: z.number(),
      min_opportunities: count,
    }),
  }),
  z.strictObject({
    ...scope,
    kind: z.literal("fip_weight"),
    values: z.strictObject({
      home_run: z.number(),
      walk_or_hbp: z.number(),
      strikeout: z.number(),
    }),
  }),
  z.strictObject({
    ...scope,
    kind: z.literal("zone_rule"),
    values: z.strictObject({
      method: id,
      half_width_ft: positive,
      top_ratio: positive.max(1),
      bottom_ratio: positive,
    }),
  }),
  z.strictObject({
    ...scope,
    kind: z.literal("trajectory_rule"),
    values: z.strictObject({
      reference_pitch_type_id: id,
      start_y_ft: positive,
      middle_y_ft: z.number().nonnegative(),
      comparison_y_ft: positive,
    }),
  }),
  z.strictObject({
    ...scope,
    kind: z.literal("calibration_rule"),
    values: z.strictObject({
      anchor_venue_id: id,
      window_days: count,
      half_life_days: positive,
      min_cell_pitches: count,
      max_cell_weight: positive,
      min_games: count,
      min_pitchers: count,
      venues: z.array(id).nonempty(),
    }),
  }),
]);
const schema = z.strictObject({
  games: z.array(sourceGame).nonempty(),
  references: z.array(reference).nonempty(),
});
export function referenceData(dir: string) {
  const { m, data, manifestHash } = readSupplement(dir, "reference");
  const input = schema.parse(data);
  unique(input.games, (g) => g.unit_id);
  unique(input.references, (r) =>
    JSON.stringify([r.season, r.competition, r.kind]),
  );
  const scopes = new Set(
    input.games.map((g) => JSON.stringify([g.season, g.competition])),
  );
  for (const r of input.references) {
    check(
      scopes.has(JSON.stringify([r.season, r.competition])),
      "Unknown reference scope",
    );
    if (r.kind === "zone_rule")
      check(r.values.top_ratio > r.values.bottom_ratio, "Invalid zone bounds");
    if (r.kind === "trajectory_rule")
      check(
        r.values.start_y_ft > r.values.comparison_y_ft &&
          r.values.comparison_y_ft > r.values.middle_y_ft,
        "Invalid trajectory planes",
      );
    if (r.kind === "calibration_rule") {
      const { venues, anchor_venue_id } = r.values;
      unique(venues, (v) => v);
      check(venues.includes(anchor_venue_id), "Anchor outside venue set");
    }
  }
  return { m, input, manifestHash };
}
export type ReferenceData = ReturnType<typeof referenceData>;
