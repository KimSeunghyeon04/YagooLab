import { type Static, Type } from "@sinclair/typebox";

const strict = { additionalProperties: false } as const;
const IdSchema = Type.String({ minLength: 1, maxLength: 200 });
const GameIdSchema = Type.String({ pattern: "^[A-Za-z0-9_-]+$", minLength: 1, maxLength: 100 });
const IsoDateSchema = Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" });
const DateTimeSchema = Type.String({
  pattern:
    "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$",
});

export const ErrorCategorySchema = Type.Union([
  Type.Literal("source"),
  Type.Literal("domain"),
  Type.Literal("persistence"),
  Type.Literal("internal"),
]);

const CatalogItemFields = {
  gameId: GameIdSchema,
  season: Type.Union([Type.Integer({ minimum: 1000, maximum: 9999 }), Type.Null()]),
  updatedAt: DateTimeSchema,
  blockingFindings: Type.Integer({ minimum: 0 }),
  warningFindings: Type.Integer({ minimum: 0 }),
} as const;

export const CatalogTeamSchema = Type.Object(
  {
    teamId: IdSchema,
    name: Type.String({ minLength: 1, maxLength: 200 }),
  },
  strict,
);

const CatalogGameSummaryFields = {
  gameDate: IsoDateSchema,
  teams: Type.Object({ away: CatalogTeamSchema, home: CatalogTeamSchema }, strict),
} as const;

export const WorkspaceDocumentGameCatalogItemSchema = Type.Object(
  {
    ...CatalogItemFields,
    ...CatalogGameSummaryFields,
    authority: Type.Union([Type.Literal("staging"), Type.Literal("quarantine")]),
    supersededCount: Type.Integer({ minimum: 0 }),
  },
  strict,
);

export const WorkspaceSourceFailureGameCatalogItemSchema = Type.Object(
  {
    ...CatalogItemFields,
    authority: Type.Literal("source_failure"),
    supersededCount: Type.Integer({ minimum: 0 }),
  },
  strict,
);

export const WorkspaceGameCatalogItemSchema = Type.Union([
  WorkspaceDocumentGameCatalogItemSchema,
  WorkspaceSourceFailureGameCatalogItemSchema,
]);

export const DatabaseGameCatalogItemSchema = Type.Object(
  {
    ...CatalogItemFields,
    ...CatalogGameSummaryFields,
    authority: Type.Literal("database"),
    currentRevision: Type.Integer({ minimum: 1 }),
    revisionCount: Type.Integer({ minimum: 1 }),
  },
  strict,
);

export const GameCatalogItemSchema = Type.Union([
  WorkspaceGameCatalogItemSchema,
  DatabaseGameCatalogItemSchema,
]);

export const ApiErrorSchema = Type.Object(
  {
    requestId: Type.String(),
    code: Type.String(),
    category: ErrorCategorySchema,
    message: Type.String(),
    retryable: Type.Boolean(),
    details: Type.Array(Type.Object({ field: Type.String(), message: Type.String() }, strict)),
  },
  strict,
);
export type ErrorCategory = Static<typeof ErrorCategorySchema>;
export type GameCatalogItem = Static<typeof GameCatalogItemSchema>;
export type ApiError = Static<typeof ApiErrorSchema>;
