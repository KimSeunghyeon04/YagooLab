import { Type, type Static } from "@sinclair/typebox";

const season = Type.Integer({ minimum: 1000, maximum: 2200 });
const date = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const label = Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" });
const playerId = Type.String({ pattern: "^\\d{5}$" });
const evidence = Type.Object(
  {
    url: Type.String({ pattern: "^https://[^\\s]+$" }),
    artifactKey: Type.String({
      pattern: "^registry/player-careers/source/[a-zA-Z0-9_/-]+\\.(?:html|json)\\.gz$",
    }),
    contentHash: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  },
  { additionalProperties: false },
);
const club = Type.Object(
  {
    name: label,
    joinedOn: Type.Union([date, Type.Null()]),
  },
  { additionalProperties: false },
);

export const OfficialPlayerCareerSchema = Type.Object(
  {
    firstSeason: season,
    lastSeason: season,
    clubs: Type.Array(club, { minItems: 1 }),
  },
  { additionalProperties: false },
);

const record = Type.Object(
  {
    playerId,
    name: label,
    career: OfficialPlayerCareerSchema,
    sources: Type.Array(evidence, { minItems: 1 }),
  },
  { additionalProperties: false },
);
export type OfficialPlayerCareerRecord = Static<typeof record>;
