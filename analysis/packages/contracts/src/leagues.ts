import { Type } from "@sinclair/typebox";
const league = Type.Object(
  {
    key: Type.String({ pattern: "^[a-z][a-z0-9-]{0,39}$" }),
    label: Type.String(),
    recordsOnly: Type.Boolean(),
    observations: Type.Optional(
      Type.Array(
        Type.Object(
          { season: Type.Integer(), games: Type.Integer({ minimum: 1 }) },
          { additionalProperties: false },
        ),
      ),
    ),
    partial: Type.Array(Type.Integer()),
    first: Type.Integer(),
    zones: Type.Record(
      Type.String(),
      Type.Object(
        {
          ruleYear: Type.Integer(),
          top: Type.Number(),
          bottom: Type.Number(),
          width: Type.Number(),
        },
        { additionalProperties: false },
      ),
    ),
    baseline: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export const LeagueCatalogSchema = Type.Array(league, { minItems: 1 });
export type League = typeof league.static;
