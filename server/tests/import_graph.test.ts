import { strict as assert } from "node:assert";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));
/** Type-only edges count too: a cycle of types is still two modules that cannot be read apart. */
const RELATIVE_IMPORT = /\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g;

type Graph = ReadonlyMap<string, readonly string[]>;
const importsOf = (file: string, source: string) =>
  [...source.matchAll(RELATIVE_IMPORT)].map(([, path]) => resolve(dirname(file), path!));

/** The first import cycle reachable from each module that starts one, as the path that closes it. */
function cycles(graph: Graph): string[][] {
  const found: string[][] = [];
  const done = new Set<string>();
  const visit = (file: string, path: readonly string[]) => {
    const start = path.indexOf(file);
    if (start >= 0) found.push([...path.slice(start), file]);
    if (start >= 0 || done.has(file)) return;
    for (const next of graph.get(file) ?? []) visit(next, [...path, file]);
    done.add(file);
  };
  for (const file of graph.keys()) visit(file, []);
  return found;
}

test("the import cycle check finds direct, indirect and type-only cycles and accepts shared leaves", () => {
  const graph = (modules: Record<string, string>): Graph =>
    new Map(Object.entries(modules).map(([file, source]) => [file, importsOf(file, source)]));
  assert.deepEqual(
    cycles(
      graph({
        "/a.ts": 'import type { B } from "./b.ts";',
        "/b.ts": 'export {\n  c,\n} from "./lib/c.ts";',
        "/lib/c.ts": 'const a = await import("../a.ts");',
      }),
    ),
    [["/a.ts", "/b.ts", "/lib/c.ts", "/a.ts"]],
  );
  assert.deepEqual(cycles(graph({ "/a.ts": 'import "./a.ts";' })), [["/a.ts", "/a.ts"]]);
  assert.deepEqual(
    cycles(
      graph({
        "/a.ts": 'import { b } from "./b.ts";\nimport { leaf } from "./leaf.ts";',
        "/b.ts": 'import { leaf } from "./leaf.ts";\nimport { z } from "zod";',
        "/leaf.ts": "",
      }),
    ),
    [],
  );
});

test("no module under server/src imports itself through others", async () => {
  const files = (await readdir(SOURCE, { recursive: true }))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => join(SOURCE, file));
  const graph = new Map<string, string[]>();
  for (const file of files) graph.set(file, importsOf(file, await readFile(file, "utf8")));
  assert.ok(graph.get(join(SOURCE, "kernel/service.ts"))!.length > 10);
  for (const [file, imports] of graph)
    for (const path of imports)
      if (path.endsWith(".ts")) assert.ok(graph.has(path), `${file}: ${path}`);
  assert.deepEqual(
    cycles(graph).map((cycle) => cycle.map((file) => relative(SOURCE, file)).join(" -> ")),
    [],
  );
});
