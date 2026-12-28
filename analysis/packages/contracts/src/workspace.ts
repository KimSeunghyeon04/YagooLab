import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const strict = { additionalProperties: false } as const;
const DateTimeSchema = Type.String({
  pattern:
    "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$",
});

export const WriterLockOwnerSchema = Type.Object(
  {
    token: Type.String({ minLength: 1 }),
    pid: Type.Integer({ minimum: 0 }),
    hostname: Type.String({ minLength: 1 }),
    acquiredAt: DateTimeSchema,
    processStartedAt: Type.Optional(DateTimeSchema),
  },
  strict,
);
export interface WriterLockOwner {
  readonly token: string;
  readonly pid: number;
  readonly hostname: string;
  readonly acquiredAt: string;
  readonly processStartedAt?: string;
}

export function parseWriterLockOwner(value: unknown): WriterLockOwner {
  return Value.Decode(WriterLockOwnerSchema, value);
}
