import { name, revision } from "@pa/semantic";
import { z } from "zod";

// Passing a Standard Schema directly makes Start replace ZodError with a generic Error.
export function validate<T extends z.ZodType>(schema: T) {
  return (input: z.input<T>): z.output<T> => schema.parse(input);
}
export const byId = z.strictObject({ id: name });
export const byRevision = byId.extend({ if_revision: revision });
export const listAssets = z
  .strictObject({
    scope: z.enum(["all", "mine", "official", "archived"]).optional(),
    search: z.string().optional(),
  })
  .optional();
