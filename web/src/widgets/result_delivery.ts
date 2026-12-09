import type { McpUiToolResultNotification } from "@modelcontextprotocol/ext-apps";
import {
  appErrorPayload,
  name,
  presentation,
  presentationFallback,
  queryResult,
  type RecordCardInput,
  recordCardInput,
  recordsPage,
  type Presentation,
  type PresentationFallback,
  type QueryResult,
  type RecordsPage,
} from "@pa/semantic";
import { z } from "zod";

type ToolResult = Partial<
  Pick<McpUiToolResultNotification["params"], "content" | "structuredContent" | "_meta" | "isError">
>;

export type ResultCardPayload = {
  run_id: string;
  explore_url: string;
  result: QueryResult;
  presentation: Presentation;
  structure_title?: string;
  presentation_fallback?: PresentationFallback;
};

type DeliveredResultCard = { ok: true; payload: ResultCardPayload } | { ok: false; error: string };

type DeliveredRecordsPage = { ok: true; payload: RecordsPage } | { ok: false; error: string };

type DeliveredRecordCard =
  | { ok: true; payload: RecordsPage; locator: RecordCardInput }
  | { ok: false; error: string };

export type RecordSort = {
  member: string;
  direction: "asc" | "desc";
};

export type RecordQueryBase = RecordCardInput & { expected_as_of?: string };

type InspectRecordsOptions = {
  search?: string;
  sort?: RecordSort;
  offset: number;
  limit: number;
  expectedAsOf?: string;
};

const resultCardPayloadSchema = z.object({
  run_id: name,
  explore_url: z.string().min(1),
  result: queryResult,
  presentation,
  structure_title: z.string().optional(),
  presentation_fallback: presentationFallback.optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function firstText(content: ToolResult["content"]): string | undefined {
  return content?.find((block) => block.type === "text")?.text;
}

export function extractToolError(result: ToolResult, fallback: string): string {
  const raw = firstText(result.content)?.trim();
  if (!raw) return fallback;
  if (raw.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const structured = appErrorPayload.safeParse(parsed);
      if (structured.success && structured.data.message.trim()) {
        return structured.data.message.trim();
      }
      if (isRecord(parsed)) {
        const message = nonEmptyString(parsed.message);
        if (message) return message;
      }
    } catch {
      return raw;
    }
  }
  return raw;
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

export function deliverResultCard(result: ToolResult): DeliveredResultCard {
  if (result.isError) {
    return { ok: false, error: extractToolError(result, "无法读取分析结果。") };
  }
  if (result._meta?.payload === undefined) {
    return { ok: false, error: "查询结果缺少结果数据。" };
  }
  const parsed = resultCardPayloadSchema.safeParse(result._meta.payload);
  return parsed.success
    ? { ok: true, payload: parsed.data }
    : { ok: false, error: "查询结果的数据格式无效。" };
}

// 逐人记录仅从私有 _meta.payload 读取，不得回退到 structuredContent 或 content
export function deliverRecordsPage(result: ToolResult): DeliveredRecordsPage {
  if (result.isError) {
    return { ok: false, error: extractToolError(result, "构成记录加载失败。") };
  }
  if (result._meta?.payload === undefined) {
    return { ok: false, error: "构成记录缺少结果数据。" };
  }
  const parsed = recordsPage.safeParse(result._meta.payload);
  return parsed.success
    ? { ok: true, payload: parsed.data }
    : { ok: false, error: "构成记录的数据格式无效。" };
}

export function deliverRecordCard(result: ToolResult): DeliveredRecordCard {
  const page = deliverRecordsPage(result);
  if (!page.ok) return page;
  const locator = recordCardInput.safeParse(result._meta?.locator);
  return locator.success
    ? { ...page, locator: locator.data }
    : { ok: false, error: "构成记录缺少单元格定位。" };
}

export function buildInspectRecordsArgs(
  base: RecordQueryBase,
  options: InspectRecordsOptions,
): Record<string, unknown> {
  const { run_id, expected_as_of, ...cell } = base;
  const expectedAsOf = expected_as_of ?? options.expectedAsOf;
  const search = options.search?.trim();
  return {
    source: { kind: "run", run_id },
    ...cell,
    ...(expectedAsOf && { expected_as_of: expectedAsOf }),
    ...(search && { search }),
    ...(options.sort && { sort: options.sort }),
    offset: Math.max(0, Math.min(50_000, Math.trunc(options.offset))),
    limit: Math.max(1, Math.min(100, Math.trunc(options.limit))),
  };
}
