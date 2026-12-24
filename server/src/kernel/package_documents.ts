import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { diagnostic, KernelError } from "@pa/kernel";
import { parse, YAMLParseError } from "yaml";

/** A package document as plain data. One that does not parse is refused like any other wrong one. */
export async function readDocument(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  try {
    return extname(path) === ".json" ? JSON.parse(text) : parse(text);
  } catch (error) {
    if (!(error instanceof YAMLParseError || error instanceof SyntaxError)) throw error;
    const [reason] = error.message.split("\n");
    throw new KernelError([
      diagnostic("SYNTAX_ERROR", "", `文档解析失败：${reason}`, "修正 YAML / JSON 语法"),
    ]);
  }
}
