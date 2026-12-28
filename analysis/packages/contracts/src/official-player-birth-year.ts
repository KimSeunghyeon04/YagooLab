import { Type, type Static } from "@sinclair/typebox";

export const PlayerBirthYearSchema = Type.Integer({ minimum: 1850, maximum: 2200 });

const evidence = Type.Object(
  {
    url: Type.String({ pattern: "^https://www\\.koreabaseball\\.com/[^\\s]+$" }),
    artifactKey: Type.String({
      pattern: "^registry/player-careers/source/[a-zA-Z0-9_/-]+\\.html\\.gz$",
    }),
    contentHash: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  },
  { additionalProperties: false },
);

const record = Type.Object(
  {
    playerId: Type.String({ pattern: "^\\d{5}$" }),
    name: Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" }),
    officialName: Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" }),
    birthYear: PlayerBirthYearSchema,
    profile: evidence,
    alias: Type.Optional(evidence),
  },
  { additionalProperties: false },
);
export type OfficialPlayerBirthYear = Static<typeof record>;
