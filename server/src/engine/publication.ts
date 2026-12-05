import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { DuckDBConnection } from "@duckdb/node-api";
import {
  departmentPathColumn,
  referencedColumns,
  yearMonth,
  type SemanticCatalog,
} from "@pa/semantic";
import { ident } from "./sql_expressions.ts";
import { z } from "zod";
import { resolveInside } from "./resolve_inside.ts";

const metadata = z.object({
  sha256: z
    .string()
    .regex(/^[\da-f]{64}$/i)
    .optional(),
  rows: z.int().nonnegative().optional(),
});
const publicationContext = {
  semantic_package: z.string().min(1).optional(),
  as_of_month: yearMonth.optional(),
};
const manifest = z.union([
  z.object({
    ...publicationContext,
    schema_version: z.literal(2).optional(),
    version: z.string().min(1),
    content_fingerprint: z.string().min(1),
    files: z.record(z.string(), metadata),
  }),
  z.object({
    ...publicationContext,
    schema_version: z.int().positive().optional(),
    build_id: z.string().min(1),
    artifacts: z.record(z.string(), metadata.extend({ file: z.string().min(1) })),
  }),
]);
interface NormalizedPublication {
  semanticPackage?: string;
  version: string;
  fingerprint: string;
  asOfMonth?: string;
  files: Map<string, z.infer<typeof metadata>>;
}
export async function readPublication(dir: string): Promise<NormalizedPublication> {
  const raw = manifest.parse(
    JSON.parse(await readFile(await resolveInside(dir, "manifest.json"), "utf8")),
  );
  if ("artifacts" in raw) {
    const files = new Map<string, z.infer<typeof metadata>>();
    for (const { file, ...meta } of Object.values(raw.artifacts)) {
      if (files.has(file)) throw new Error(`Duplicate published file: ${file}`);
      files.set(file, meta);
    }
    return {
      semanticPackage: raw.semantic_package,
      version: raw.build_id,
      fingerprint: raw.build_id,
      asOfMonth: raw.as_of_month,
      files,
    };
  }
  return {
    semanticPackage: raw.semantic_package,
    version: raw.version,
    fingerprint: raw.content_fingerprint,
    asOfMonth: raw.as_of_month,
    files: new Map(Object.entries(raw.files)),
  };
}
const integers = /^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT)|HUGEINT)$/;
const timestamps = /^(?:DATE|TIMESTAMP(?:_S|_MS|_NS| WITH TIME ZONE)?)$/;
function compatible(type: string, expected: string) {
  switch (expected) {
    case "VARCHAR":
      return type === "VARCHAR";
    case "period_month":
      return timestamps.test(type);
    case "date":
      return type === "VARCHAR" || timestamps.test(type);
    case "number":
      return integers.test(type) || /^(FLOAT|DOUBLE|DECIMAL\(\d+,\d+\))$/.test(type);
    case "boolean":
      return type === "BOOLEAN" || integers.test(type);
    default:
      return !/^(?:STRUCT|LIST|ARRAY|MAP|UNION|BLOB)\b|\]$/i.test(type);
  }
}
export async function verifyPublication(
  catalog: SemanticCatalog,
  snapshotDir: string,
  conn: DuckDBConnection,
) {
  const publication = await readPublication(snapshotDir);
  if (
    publication.semanticPackage !== undefined &&
    publication.semanticPackage !== catalog.manifest.id
  )
    throw new Error("Publication semantic_package mismatch");
  const paths = new Map<string, string>();
  for (const [name, meta] of publication.files) {
    const file = await resolveInside(snapshotDir, name);
    paths.set(name, file);
    if (meta.sha256) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      if (hash.digest("hex") !== meta.sha256.toLowerCase())
        throw new Error(`SHA-256 mismatch: ${name}`);
    }
  }
  const files = new Map<string, string>();
  for (const d of catalog.datasets.values()) {
    const file = paths.get(d.parquet);
    if (!file) throw new Error(`Unpublished dataset: ${d.id}`);
    files.set(d.id, file);
    const description = await conn.runAndReadAll("DESCRIBE SELECT * FROM read_parquet(?)", [file]);
    const columns = new Map(
      description.getRowObjectsJson().map((r) => [String(r.column_name), String(r.column_type)]),
    );
    const missing = [...referencedColumns(catalog, d)].filter((col) => !columns.has(col));
    if (missing.length) throw new Error(`${d.parquet}: missing columns ${missing.join(", ")}`);
    const check = (col: string, expected: string) => {
      const actual = columns.get(col)!;
      if (!compatible(actual, expected))
        throw new Error(`${d.parquet}.${col}: expected ${expected}, found ${actual}`);
    };
    check(d.time_columns.period_month, "period_month");
    const labelPath = catalog.manifest.org_scope.department_tree?.label_path_column;
    if (labelPath && departmentPathColumn(catalog, d)) check(labelPath, "VARCHAR");
    for (const dim of d.dimensions) check(dim.column, dim.type);
    for (const m of catalog.metrics.values()) {
      if (!("dataset" in m) || m.dataset !== d.id) continue;
      const agg = m.agg.op === "period_average" ? m.agg.value : m.agg;
      if (agg.op === "sum" || agg.op === "avg") check(agg.column, "number");
    }
  }
  const availableThrough = new Map<string, string | null>();
  for (const source of catalog.manifest.time_sources) {
    const d = catalog.datasets.get(source.anchor_dataset)!;
    const [row] = (
      await conn.runAndReadAll(
        `SELECT strftime(max(${ident(d.time_columns.period_month)}), '%Y-%m') AS month FROM read_parquet(?)`,
        [files.get(d.id)!],
      )
    ).getRowObjectsJson();
    availableThrough.set(source.id, row.month as string | null);
  }
  const calendars = catalog.manifest.time_sources.filter((s) => s.kind === "calendar");
  const anchor = calendars.find((s) => s.primary) ?? calendars[0];
  const asOfMonth = publication.asOfMonth ?? (anchor && availableThrough.get(anchor.id));
  if (!asOfMonth) throw new Error("Missing publication as_of_month and calendar anchor");
  return { publication, files, availableThrough, asOfMonth };
}
