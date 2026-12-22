import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { parse } from "yaml";
export async function readDocument(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  return extname(path) === ".json" ? JSON.parse(text) : parse(text);
}
