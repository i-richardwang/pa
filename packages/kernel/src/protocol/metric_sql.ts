import { z } from "zod";
import { HybridUnitSchema, type CanonicalHybridUnit } from "./hybrid_shape.ts";
import { ParamDefSchema } from "./schema_primitives.ts";
import { SiteSchema } from "./reading.ts";

export const SqlBlockSchema = z.strictObject({
  text: z.string(),
  sites: z.array(SiteSchema).optional(),
  metric: z.strictObject({ id: z.string(), version: z.string() }).optional(),
});
export type SqlBlock = z.infer<typeof SqlBlockSchema>;

export const MetricSqlSchema = z.strictObject({
  blocks: z.array(SqlBlockSchema).min(1),
  context: z.string().optional(),
});
export type MetricSql = z.infer<typeof MetricSqlSchema>;

export interface MetricDefinitionDoc {
  recipe: CanonicalHybridUnit;
  sql: MetricSql;
}

export const MetricDefinitionDocSchema = z.strictObject({
  recipe: HybridUnitSchema.extend({ params: z.array(ParamDefSchema).optional() }),
  sql: MetricSqlSchema,
}) satisfies z.ZodType<MetricDefinitionDoc>;

export const metricSqlText = ({ blocks }: MetricSql): string =>
  blocks.map((b) => b.text).join("\n");
