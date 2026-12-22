import { EntityIdSchema, EntityIdsSchema } from "@pa/kernel/protocol";
import { z } from "zod";

export const TermInputSchema = z.strictObject({
  name: EntityIdSchema,
  definition: z.string().trim().min(1).max(8000),
  context: z.string().max(8000).nullish(),
  aliases: EntityIdsSchema.optional(),
  /** Public sources, columns or certified units the term explains. */
  members: EntityIdsSchema.optional(),
});
export type TermInput = z.infer<typeof TermInputSchema>;
export const TermUpdateInputSchema = TermInputSchema.partial();

export interface BusinessTerm {
  id: string;
  name: string;
  definition: string;
  context: string | null;
  aliases: string[];
  members: string[];
  /** `offline`: the member left the public workspace since the term was saved. */
  member_status: Record<string, "active" | "offline">;
  archived_at: string | null;
  updated_at: string;
}
