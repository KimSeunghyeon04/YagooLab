import { type Static, Type } from "@sinclair/typebox";
import {
  HalfSchema,
  IdentifierSchema,
  PlayerIdSchema,
  strict,
  ZonedDateTimeSchema,
} from "./primitives.js";

export const TeamSchema = Type.Object(
  { teamId: IdentifierSchema, name: Type.String({ minLength: 1, maxLength: 100 }) },
  strict,
);
const TrackingSourceSchema = Type.Object(
  {
    endpoint: Type.String({ minLength: 1, maxLength: 100 }),
    blockIndex: Type.Integer({ minimum: 0 }),
    rowIndex: Type.Integer({ minimum: 0 }),
  },
  strict,
);
const TrackingPendingResolutionSchema = Type.Object({ kind: Type.Literal("pending") }, strict);
const TrackingLinkedResolutionSchema = Type.Object(
  { kind: Type.Literal("linked"), pitchEventId: IdentifierSchema },
  strict,
);
const TrackingDuplicateResolutionSchema = Type.Object(
  { kind: Type.Literal("duplicate"), canonicalTrackingId: IdentifierSchema },
  strict,
);
export const TrackingExclusionReasonSchema = Type.Union([
  Type.Literal("not_a_pitch"),
  Type.Literal("provider_conflict"),
  Type.Literal("invalid_measurement"),
  Type.Literal("manual_other"),
]);
const TrackingExcludedResolutionSchema = Type.Object(
  {
    kind: Type.Literal("excluded"),
    reason: TrackingExclusionReasonSchema,
    note: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  },
  strict,
);
export const TrackingResolutionSchema = Type.Union([
  TrackingPendingResolutionSchema,
  TrackingLinkedResolutionSchema,
  TrackingDuplicateResolutionSchema,
  TrackingExcludedResolutionSchema,
]);
export const TrackingCandidateSchema = Type.Object(
  {
    trackingId: IdentifierSchema,
    source: TrackingSourceSchema,
    sourcePitchId: Type.Optional(IdentifierSchema),
    sourcePitchOrdinal: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], {
      description:
        "제공자 ballcount 원천값. tracking 관측 순번일 수 있으며 PA 실제 투구 순번이 아니다.",
    }),
    sequence: Type.Integer({ minimum: 0 }),
    inning: Type.Integer({ minimum: 1, maximum: 99 }),
    half: HalfSchema,
    plateAppearanceEventId: Type.Optional(IdentifierSchema),
    pitcherId: Type.Optional(PlayerIdSchema),
    batterId: Type.Optional(PlayerIdSchema),
    observedAt: Type.Optional(ZonedDateTimeSchema),
    stance: Type.Optional(Type.Union([Type.Literal("L"), Type.Literal("R"), Type.Literal("S")])),
    x0: Type.Optional(Type.Number()),
    y0: Type.Optional(Type.Number()),
    z0: Type.Optional(Type.Number()),
    vx0: Type.Optional(Type.Number()),
    vy0: Type.Optional(Type.Number()),
    vz0: Type.Optional(Type.Number()),
    ax: Type.Optional(Type.Number()),
    ay: Type.Optional(Type.Number()),
    az: Type.Optional(Type.Number()),
    crossPlateX: Type.Optional(Type.Number()),
    crossPlateY: Type.Optional(Type.Number()),
    topSz: Type.Optional(Type.Number()),
    bottomSz: Type.Optional(Type.Number()),
    resolution: TrackingResolutionSchema,
  },
  strict,
);
export type TrackingCandidate = Static<typeof TrackingCandidateSchema>;
