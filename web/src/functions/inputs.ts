import { EntityIdSchema } from "@pa/kernel/protocol";
import { z } from "zod";

// Passing a Standard Schema directly makes Start replace ZodError with a generic Error.
export function validate<T extends z.ZodType>(schema: T) {
  return (input: z.input<T>): z.output<T> => schema.parse(input);
}

export const byId = z.strictObject({ id: EntityIdSchema });
export const byRunId = z.strictObject({ run_id: EntityIdSchema });

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * Kernel views are plain JSON by construction, but their open fields (parameter values, literal
 * defaults) are typed `unknown`, which the RPC serializer rejects. `Wire<T>` narrows exactly those
 * fields to JSON and stays assignable to `T`, so the console keeps reading protocol types: mapped
 * this way, a list stays a list and a tuple keeps its length.
 */
export type Wire<T> = unknown extends T
  ? JsonValue
  : T extends object
    ? { [K in keyof T]: Wire<T[K]> }
    : T;

export function wire<T>(value: T): Wire<T> {
  return value as Wire<T>;
}
