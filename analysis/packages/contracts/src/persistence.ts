import { type Static, Type } from "@sinclair/typebox";
import { DatabaseGameCatalogItemSchema, GameCatalogItemSchema } from "./collection.js";

const strict = { additionalProperties: false } as const;
const GameIdSchema = Type.String({
  pattern: "^[A-Za-z0-9_-]+$",
  minLength: 1,
  maxLength: 100,
});
const HashSchema = Type.String({ pattern: "^[0-9a-f]{64}$" });
const DateTimeSchema = Type.String({
  pattern:
    "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$",
});

export const RevisionCatalogItemSchema = Type.Object(
  {
    revision: Type.Integer({ minimum: 1 }),
    documentHash: HashSchema,
    projectionHash: HashSchema,
    sealed: Type.Boolean(),
    createdAt: DateTimeSchema,
    sealedAt: Type.Union([DateTimeSchema, Type.Null()]),
    original: Type.Boolean(),
    current: Type.Boolean(),
  },
  strict,
);

export const RevisionCatalogSchema = Type.Object(
  {
    gameId: GameIdSchema,
    currentRevision: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    revisions: Type.Array(RevisionCatalogItemSchema),
  },
  strict,
);
export type RevisionCatalog = Static<typeof RevisionCatalogSchema>;
export const DatabaseGamesQuerySchema = Type.Object(
  {
    page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
    season: Type.Optional(Type.Integer({ minimum: 1000, maximum: 9999 })),
    search: Type.Optional(Type.String({ maxLength: 200 })),
    authority: Type.Union([Type.Literal("staging"), Type.Literal("database")]),
  },
  strict,
);
export const DatabaseGamesSchema = Type.Object(
  {
    games: Type.Array(GameCatalogItemSchema, { maxItems: 200 }),
    total: Type.Integer({ minimum: 0 }),
    page: Type.Integer({ minimum: 1 }),
    limit: Type.Integer({ minimum: 1, maximum: 200 }),
    seasons: Type.Array(Type.Integer({ minimum: 1000, maximum: 9999 })),
  },
  strict,
);
export const ReplayCatalogQuerySchema = Type.Object(
  {
    page: DatabaseGamesQuerySchema.properties.page,
    limit: DatabaseGamesQuerySchema.properties.limit,
    season: DatabaseGamesQuerySchema.properties.season,
    search: Type.Optional(Type.String()),
    gameDate: Type.Optional(Type.String({ format: "date" })),
    selectedGameId: Type.Optional(GameIdSchema),
  },
  strict,
);
export const ReplayCatalogPageSchema = Type.Object(
  {
    games: Type.Array(DatabaseGameCatalogItemSchema, { maxItems: 200 }),
    selectedGame: Type.Union([DatabaseGameCatalogItemSchema, Type.Null()]),
    total: DatabaseGamesSchema.properties.total,
    page: DatabaseGamesSchema.properties.page,
    limit: DatabaseGamesSchema.properties.limit,
  },
  strict,
);
export const ReplayCatalogCalendarSchema = Type.Array(
  Type.Object(
    {
      season: Type.Integer({ minimum: 1000, maximum: 9999 }),
      gameDate: Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
      count: Type.Integer({ minimum: 1 }),
    },
    strict,
  ),
);
export type ReplayCatalogQuery = Static<typeof ReplayCatalogQuerySchema>;
export type ReplayCatalogCalendar = Static<typeof ReplayCatalogCalendarSchema>;
