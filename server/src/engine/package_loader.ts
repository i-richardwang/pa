import { readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { assembleSemanticPackage, referencedColumns, type SemanticCatalog } from "@pa/semantic";
import { parseDocument } from "yaml";
import { z } from "zod";

export async function resolveInside(root: string, path: string) {
  const base = await realpath(root);
  if (isAbsolute(path)) throw new Error(`Expected relative path: ${path}`);
  const inside = (target: string) => {
    const offset = relative(base, target);
    if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset))
      throw new Error(`Path outside root: ${path}`);
    return target;
  };
  return inside(await realpath(inside(resolve(base, path))));
}
export async function readYaml(root: string, path: string): Promise<unknown> {
  const document = parseDocument(await readFile(await resolveInside(root, path), "utf8"));
  if (document.errors.length || document.warnings.length)
    throw new Error(`${path}: ${[...document.errors, ...document.warnings].join("; ")}`);
  return document.toJS({ maxAliasCount: 1000 });
}
export async function yamlNames(root: string, dir: string) {
  return (await readdir(await resolveInside(root, dir))).filter((n) => /\.ya?ml$/.test(n)).sort();
}
export async function verifySnapshotFiles(
  catalog: SemanticCatalog,
  snapshot: string,
  connection: DuckDBConnection,
) {
  const paths = new Map<string, string>();
  for (const dataset of catalog.datasets.values()) {
    const file = await resolveInside(snapshot, dataset.parquet);
    paths.set(dataset.id, file);
    const data = await connection.runAndReadAll("DESCRIBE SELECT * FROM read_parquet(?)", [file]);
    const columns = new Set(data.getRowObjectsJson().map((row) => row.column_name));
    const missing = [...referencedColumns(catalog, dataset)].filter((c) => !columns.has(c));
    if (missing.length)
      throw new Error(`${dataset.parquet}: missing columns ${missing.join(", ")}`);
  }
  return paths;
}
export async function verifyParquet(catalog: SemanticCatalog, dataDir: string) {
  const snapshot = await resolveInside(dataDir, "current");
  const instance = await DuckDBInstance.create(":memory:");
  try {
    const connection = await instance.connect();
    try {
      await verifySnapshotFiles(catalog, snapshot, connection);
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}
export async function loadSemanticPackage(root: string, dataDir?: string) {
  const datasets: unknown[] = [],
    templates: unknown[] = [],
    metrics: unknown[] = [];
  for (const name of await yamlNames(root, "datasets")) {
    const doc = await readYaml(root, join("datasets", name));
    if (/^_shared\.ya?ml$/.test(name))
      templates.push(...z.strictObject({ templates: z.array(z.unknown()) }).parse(doc).templates);
    else datasets.push(doc);
  }
  for (const name of await yamlNames(root, "metrics")) {
    const doc = await readYaml(root, join("metrics", name));
    metrics.push(...z.strictObject({ metrics: z.array(z.unknown()).min(1) }).parse(doc).metrics);
  }
  const catalog = assembleSemanticPackage({
    manifest: await readYaml(root, "package.yml"),
    datasets,
    templates,
    metrics,
    policies: await readYaml(root, "policies.yml"),
  });
  if (dataDir !== undefined) await verifyParquet(catalog, dataDir);
  return catalog;
}
