import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { assembleSemanticPackage, type SemanticCatalog } from "@pa/semantic";
import { verifyPublication } from "./publication.ts";
import { resolveInside } from "./resolve_inside.ts";
export { resolveInside } from "./resolve_inside.ts";
import { parseDocument } from "yaml";
import { z } from "zod";

export async function readYaml(root: string, path: string): Promise<unknown> {
  const document = parseDocument(await readFile(await resolveInside(root, path), "utf8"));
  if (document.errors.length || document.warnings.length)
    throw new Error(`${path}: ${[...document.errors, ...document.warnings].join("; ")}`);
  return document.toJS({ maxAliasCount: 1000 });
}
export async function yamlNames(root: string, dir: string) {
  return (await readdir(await resolveInside(root, dir))).filter((n) => /\.ya?ml$/.test(n)).sort();
}
export async function verifyParquet(catalog: SemanticCatalog, dataDir: string) {
  const snapshot = await resolveInside(dataDir, "current");
  const instance = await DuckDBInstance.create(":memory:");
  try {
    const connection = await instance.connect();
    try {
      await verifyPublication(catalog, snapshot, connection);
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
