import { DiagnosticDispositionSchema, RankingConflictSchema } from "@pa/kernel/protocol";
import { z } from "zod";

const AppErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "SESSION_BUSY",
  "HANDOFF_UNAVAILABLE",
  "LIMIT_EXCEEDED",
  "TOO_MANY_REQUESTS",
  "SERVICE_UNAVAILABLE",
  "QUERY_TIMEOUT",
  "ABORTED",
  "PII_UNAUTHORIZED",
  "STALE_PUBLICATION",
  "KERNEL_DIAGNOSTICS",
  "INTERNAL_ERROR",
]);
export type AppErrorCode = z.infer<typeof AppErrorCodeSchema>;

export const AppErrorPayloadSchema = z.object({
  code: AppErrorCodeSchema,
  message: z.string(),
  details: z.unknown().optional(),
  diagnostics: z
    .array(
      z.object({
        node_id: z.string().optional(),
        disposition: DiagnosticDispositionSchema.optional(),
        ranking: RankingConflictSchema.optional(),
        code: z.string(),
        message: z.string(),
        suggestion: z.string().optional(),
      }),
    )
    .optional(),
});
export type AppErrorPayload = z.infer<typeof AppErrorPayloadSchema>;
