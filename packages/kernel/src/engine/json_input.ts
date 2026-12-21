import { diagnostic, KernelError } from "../protocol/types.ts";
export function syntax(nodeId: string, message: string, suggestion: string): KernelError {
  return new KernelError([diagnostic("SYNTAX_ERROR", nodeId, message, suggestion)]);
}

/** Agents sometimes send JSON as a string; one nested level of string encoding is also undone. */
export function unwrapJsonInput(raw: unknown, fieldName: string): unknown {
  if (typeof raw !== "string") return raw;
  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw syntax(
        "",
        `字段「${fieldName}」是字符串但不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        "请直接传入 JSON 对象或数组；若只能传字符串，请确保双引号与转义完整",
      );
    }
  };
  const value = parse(raw);
  return typeof value === "string" && /^\s*[[{]/.test(value) ? parse(value) : value;
}
