import type { McpUiToolResultNotification } from "@modelcontextprotocol/ext-apps";

type ToolResult = Partial<Pick<McpUiToolResultNotification["params"], "content" | "isError">>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** A failed tool call's message: the membrane's JSON `message`, else the raw text. */
export function extractToolError(result: ToolResult, fallback: string): string {
  const raw = result.content?.find((block) => block.type === "text")?.text.trim();
  if (!raw) return fallback;
  if (!raw.startsWith("{")) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return (isRecord(parsed) && nonEmptyString(parsed.message)) || raw;
  } catch {
    return raw;
  }
}

export function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

export function runIdFrom(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return nonEmptyString(value.run_id);
}
