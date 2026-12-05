import { z } from "zod";
import { yearMonth } from "./time_contract.ts";

const metadata = z.object({
  sha256: z
    .string()
    .regex(/^[\da-f]{64}$/i)
    .optional(),
  rows: z.int().nonnegative().optional(),
  available_through: yearMonth.optional(),
});
export const publicationManifest = z.object({
  schema_version: z.literal(2),
  semantic_package: z.string().min(1).optional(),
  version: z.string().min(1),
  content_fingerprint: z.string().min(1),
  as_of_month: yearMonth.optional(),
  files: z.record(z.string(), metadata),
});
