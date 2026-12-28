import { Type } from "@sinclair/typebox";
const count = Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]);
const text = Type.String({ minLength: 1 });
export const PublishedLinesSchema = Type.Array(
  Type.Object(
    {
      game: text,
      date: text,
      competition: text,
      team: text,
      player: text,
      name: Type.Union([text, Type.Null()]),
      role: Type.Union([Type.Literal("batting"), Type.Literal("pitching")]),
      atBats: count,
      hits: count,
      walks: count,
      strikeouts: count,
      outs: count,
      pitches: count,
    },
    { additionalProperties: false },
  ),
  { maxItems: 201 },
);
