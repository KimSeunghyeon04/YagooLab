import {
  ContractValidationError,
  InvalidAnalysisScopeError,
  type ErrorCategory,
} from "@bw/contracts";
import {
  DatabaseContractError,
  GameRevisionNotFoundError,
  PersistenceIntegrityError,
} from "@bw/persistence";
import type { FastifyInstance } from "fastify";
import { InvalidReplayCursorError } from "./replay-service.js";
import { apiError, hasValidation } from "./routes/http.js";
import { InvalidPitchClusterCountError } from "./pitch-analysis-service.js";
import { PitchAnalysisBusyError } from "./pitch-clustering-workers.js";
import { ComputationBusyError } from "./computation-pool.js";
import {
  AnalysisModelJobConflictError,
  AnalysisModelJobNotFoundError,
} from "./jobs/analysis-model-job-manager.js";

interface HttpErrorDescriptor {
  readonly status: number;
  readonly code: string;
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly matches: (error: Error) => boolean;
}

import { UnsupportedReferenceError } from "@bw/persistence";
const HTTP_ERROR_DESCRIPTORS: readonly HttpErrorDescriptor[] = [
  descriptor(422, "unsupported_reference", "domain", false, UnsupportedReferenceError),
  descriptor(409, "analysis_model_job_conflict", "domain", false, AnalysisModelJobConflictError),
  descriptor(404, "analysis_model_job_not_found", "domain", false, AnalysisModelJobNotFoundError),
  descriptor(400, "invalid_analysis_scope", "domain", false, InvalidAnalysisScopeError),
  descriptor(400, "invalid_pitch_cluster_count", "domain", false, InvalidPitchClusterCountError),
  descriptor(503, "pitch_analysis_busy", "domain", true, PitchAnalysisBusyError),
  descriptor(503, "computation_busy", "domain", true, ComputationBusyError),
  descriptor(404, "revision_not_found", "domain", false, GameRevisionNotFoundError),
  descriptor(400, "invalid_replay_cursor", "domain", false, InvalidReplayCursorError),
  descriptor(503, "database_contract", "persistence", true, DatabaseContractError),
  descriptor(500, "integrity_error", "persistence", false, PersistenceIntegrityError),
];

export function installHttpErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ContractValidationError) {
      return reply.code(400).send(
        apiError(
          request.id,
          "contract_validation",
          "domain",
          "분석 자료가 계약을 위반합니다.",
          false,
          error.issues.map((issue) => ({ field: issue.path, message: issue.message })),
        ),
      );
    }
    if (error instanceof Error) {
      const known = HTTP_ERROR_DESCRIPTORS.find((candidate) => candidate.matches(error));
      if (known !== undefined) {
        return reply
          .code(known.status)
          .send(apiError(request.id, known.code, known.category, error.message, known.retryable));
      }
    }
    if (hasValidation(error)) {
      return reply
        .code(400)
        .send(
          apiError(
            request.id,
            "invalid_request",
            "domain",
            "요청 형식이 올바르지 않습니다.",
            false,
          ),
        );
    }
    request.log.error({ err: error }, "request failed");
    return reply
      .code(500)
      .send(
        apiError(
          request.id,
          "internal_error",
          "internal",
          "요청 처리 중 오류가 발생했습니다.",
          false,
        ),
      );
  });
}

function descriptor<E extends Error>(
  status: number,
  code: string,
  category: ErrorCategory,
  retryable: boolean,
  constructor: abstract new (...args: never[]) => E,
): HttpErrorDescriptor {
  return {
    status,
    code,
    category,
    retryable,
    matches: (error) => error instanceof constructor,
  };
}
