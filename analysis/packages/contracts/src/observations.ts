import { Type } from "@sinclair/typebox";
const n = Type.Integer({ minimum: 0 });
const text = Type.String();
const optional = Type.Union([text, Type.Null()]);
const strict = { additionalProperties: false };
export const ObservedExpectancySchema = Type.Array(
  Type.Object(
    {
      state: Type.Integer({ minimum: 0, maximum: 23 }),
      count: n,
      runs: n,
    },
    strict,
  ),
);
export const ObservedGameSchema = Type.Array(
  Type.Object(
    {
      number: n,
      inning: n,
      bottom: Type.Boolean(),
      away: n,
      home: n,
      batter: text,
      pitcher: text,
      outs: n,
      after: n,
      first: optional,
      second: optional,
      third: optional,
      event: text,
      runs: n,
      sequence: optional,
    },
    strict,
  ),
);
