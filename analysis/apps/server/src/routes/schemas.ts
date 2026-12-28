import { Type } from "@sinclair/typebox";

const strict = { additionalProperties: false } as const;
export const GameParamsSchema = Type.Object(
  {
    gameId: Type.String({ pattern: "^[A-Za-z0-9_-]+$", minLength: 1, maxLength: 100 }),
  },
  strict,
);
export const RevisionParamsSchema = Type.Object(
  {
    gameId: Type.String({ pattern: "^[A-Za-z0-9_-]+$", minLength: 1, maxLength: 100 }),
    revision: Type.Integer({ minimum: 1 }),
  },
  strict,
);
