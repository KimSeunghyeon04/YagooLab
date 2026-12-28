export {
  PitchCallSchema,
  PitchMetadataSchema,
  PlateResultSchema,
  RunnerOutKindSchema,
  StagingRelayEventKindSchema,
  SubstitutionEventSchema,
  type PitchCall,
  type PitchMetadata,
  type PlateResult,
  type RunnerAdvanceReason,
  type RunnerOutKind,
  type StagingRelayEvent,
} from "./game-document/events.js";
export { HalfSchema, SideSchema, type Half, type Side } from "./game-document/primitives.js";
export { TeamSchema, type TrackingCandidate } from "./game-document/records.js";

export interface ContractIssue {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

export class ContractValidationError extends Error {
  public constructor(public readonly issues: readonly ContractIssue[]) {
    super(issues.map((item) => `${item.path}: ${item.message}`).join("\n"));
    this.name = "ContractValidationError";
  }
}
