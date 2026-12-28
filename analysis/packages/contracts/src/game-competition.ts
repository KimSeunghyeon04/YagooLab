import { Type } from "@sinclair/typebox";
export const gameCompetitions = ["preseason", "regular", "postseason", "allstar"] as const;
export const GameCompetitionSchema = Type.Union([
  Type.Literal("preseason"),
  Type.Literal("regular"),
  Type.Literal("postseason"),
  Type.Literal("allstar"),
]);
