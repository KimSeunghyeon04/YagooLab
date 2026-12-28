import { z } from "zod";
import { check } from "./facts.ts";
import { id, digest, readSupplement, unique } from "./supplement.ts";

const n = z.int().positive(),
  date = z.iso.date().nullable();
const entity = z.enum(["player", "team"]);
import { sourceGame } from "./snapshot-inherit.ts";
const game = sourceGame.extend({ roster_size: z.int().nonnegative() });
const link = z.strictObject({
  entity_kind: entity,
  entity_id: id,
  identity_key: id,
  catalog_id: id,
  resolution: id,
  canonical_id: id,
});
const profile = z.strictObject({
  player_id: id,
  display_name: id,
  birth_year: n.nullable(),
  first_season: n.nullable(),
  last_season: n.nullable(),
});
const club = z.strictObject({
  player_id: id,
  club_order: n,
  club_name: id,
  joined_on: date,
});
const registry = z.strictObject({
  season: n,
  revision: n,
  source_bundle_hash: digest,
});
const stint = z.strictObject({
  season: n,
  revision: n,
  stint_sequence: z.int().nonnegative(),
  stint_kind: z.enum(["organization_affiliation", "first_team_registration"]),
  player_identity_key: id,
  team_identity_key: id,
  player_catalog_id: id,
  team_catalog_id: id,
  valid_from: date,
  valid_to: date,
  left_censored: z.boolean(),
  right_censored: z.boolean(),
});
const bundle = z.strictObject({
  games: z.array(game).min(1),
  links: z.array(link).min(1),
  profiles: z.array(profile),
  clubs: z.array(club),
  registry: z.array(registry),
  stints: z.array(stint),
  career_hash: digest,
  birth_hash: digest,
});

export function identity(dir: string) {
  const { m, data, manifestHash } = readSupplement(dir, "identity");
  const input = bundle.parse(data);
  unique(input.games, (g) => g.unit_id);
  const key = (kind: string, value: string) => JSON.stringify([kind, value]);
  const links = unique(input.links, (x) => key(x.entity_kind, x.entity_id));
  const sources = unique(input.links, (x) =>
    key(x.entity_kind, x.identity_key),
  );
  const catalogs = new Map<string, string>();
  for (const x of input.links) {
    const target = links.get(key(x.entity_kind, x.canonical_id));
    const group = key(x.entity_kind, x.catalog_id);
    check(
      target &&
        target.entity_id === target.canonical_id &&
        target.catalog_id === x.catalog_id &&
        (!catalogs.has(group) || catalogs.get(group) === x.canonical_id),
      "Invalid representative",
    );
    check(
      x.resolution !== "provisional" || x.canonical_id === x.entity_id,
      "Provisional merge",
    );
    catalogs.set(group, x.canonical_id);
  }
  const profiles = unique(input.profiles, (x) => x.player_id);
  const last = new Map<string, z.infer<typeof club>>();
  for (const x of input.clubs) {
    const p = profiles.get(x.player_id),
      previous = last.get(x.player_id);
    check(
      p &&
        p.first_season !== null &&
        p.last_season !== null &&
        x.club_order === (previous?.club_order ?? 0) + 1,
      "Invalid club order",
    );
    check(
      previous
        ? x.joined_on !== null &&
            x.joined_on > (previous.joined_on ?? "") &&
            x.joined_on >= p.first_season + "-01-01" &&
            x.joined_on <= p.last_season + "-12-31"
        : x.joined_on === null,
      "Invalid club date",
    );
    last.set(x.player_id, x);
  }
  for (const p of input.profiles) {
    check(
      links.get(key("player", p.player_id))?.canonical_id === p.player_id,
      "Unknown profile",
    );
    check(
      p.first_season === null
        ? p.last_season === null && p.birth_year !== null
        : p.last_season !== null &&
            p.first_season <= p.last_season &&
            last.has(p.player_id),
      "Incomplete career",
    );
  }
  const years = unique(input.registry, (x) => x.season);
  unique(input.stints, (x) => JSON.stringify([x.season, x.stint_sequence]));
  for (const x of input.stints) {
    check(
      years.get(x.season)?.revision === x.revision &&
        (!x.valid_from || !x.valid_to || x.valid_from < x.valid_to),
      "Invalid registration interval",
    );
    for (const [kind, raw, catalog] of [
      ["player", x.player_identity_key, x.player_catalog_id],
      ["team", x.team_identity_key, x.team_catalog_id],
    ] as const) {
      const r = sources.get(key(kind, raw));
      check(!r || r.catalog_id === catalog, "Registry identity conflict");
    }
  }
  return { m, input, manifestHash };
}
export type Identity = ReturnType<typeof identity>;
