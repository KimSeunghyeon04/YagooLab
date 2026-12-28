import { type ErrorCategory } from "@bw/contracts";

export function apiError(
  requestId: string,
  code: string,
  category: ErrorCategory,
  message: string,
  retryable: boolean,
  details: { field: string; message: string }[] = [],
) {
  return { requestId, code, category, message, retryable, details };
}

export function hasValidation(error: unknown): error is { readonly validation: unknown } {
  return typeof error === "object" && error !== null && "validation" in error;
}
