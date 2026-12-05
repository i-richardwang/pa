import {
  appErrorPayload,
  name,
  presentation,
  presentationFallback,
  queryResult,
  recordsPage,
  row,
  semanticQuery,
  type Presentation,
  type PresentationFallback,
  type QueryResult,
  type RecordsPage,
  type ResultRow,
  type SemanticQuery,
} from "@pa/semantic";
import { z } from "zod";

export type ToolResult = {
  content?: readonly { type: string; text?: unknown }[];
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
  isError?: boolean;
};

export type ResultCardPayload = {
  run_id: string;
  explore_url: string;
  result: QueryResult;
  presentation: Presentation;
  structure_title?: string;
  presentation_fallback?: PresentationFallback;
};

export type DeliveredResultCard =
  | { ok: true; payload: ResultCardPayload }
  | { ok: false; error: string };

export type DeliveredRecordsPage =
  | { ok: true; payload: RecordsPage }
  | { ok: false; error: string };

export type RecordSort = {
  member: string;
  direction: "asc" | "desc";
};

export type RecordQueryBase = {
  run_id?: string;
  report_id?: string;
  board_id?: string;
  query?: SemanticQuery;
  time_override?: unknown;
  org_filter?: unknown;
  metric?: string;
  column?: string;
  bucket_idx?: number;
  cell_coordinates: ResultRow;
  summary?: boolean;
  expected_as_of?: string;
};

export type RecordQueryInitialOptions = {
  search?: string;
  sort?: RecordSort;
  offset?: number;
  limit?: number;
};

export type InspectRecordsOptions = {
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

const recordSortSchema = z.strictObject({
  member: z.string().min(1),
  direction: z.enum(["asc", "desc"]),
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
  const item = content?.find((block) => block.type === "text" && typeof block.text === "string");
  return typeof item?.text === "string" ? item.text : undefined;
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
      // 非 JSON 错误文本直接按原文展示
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
  const metaPayload = result._meta?.payload;
  const structured = isRecord(result.structuredContent) ? result.structuredContent : undefined;
  const raw = isRecord(metaPayload)
    ? {
        ...(structured?.run_id !== undefined ? { run_id: structured.run_id } : {}),
        ...(structured?.explore_url !== undefined ? { explore_url: structured.explore_url } : {}),
        ...metaPayload,
      }
    : structured && "result" in structured && "presentation" in structured
      ? structured
      : undefined;

  if (!raw) {
    return { ok: false, error: "查询结果缺少结果数据。" };
  }
  const parsed = resultCardPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "查询结果的数据格式无效。" };
  }
  return { ok: true, payload: parsed.data };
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

export function extractRecordQueryBase(raw: unknown): RecordQueryBase | null {
  if (!isRecord(raw)) return null;
  const runId = nonEmptyString(raw.run_id);
  const reportId = nonEmptyString(raw.report_id);
  const parsedQuery = raw.query !== undefined ? semanticQuery.safeParse(raw.query) : undefined;
  const query = parsedQuery?.success ? parsedQuery.data : undefined;

  // 服务端 inspect_records 要求 run_id / report_id / query 三选一
  const sourceCount = Number(Boolean(runId)) + Number(Boolean(reportId)) + Number(Boolean(query));
  if (sourceCount !== 1) return null;

  const summary = raw.summary === true ? true : undefined;
  let cellCoordinates: ResultRow | undefined;
  if (raw.cell_coordinates !== undefined) {
    const parsedCoords = row.safeParse(raw.cell_coordinates);
    if (!parsedCoords.success) return null;
    cellCoordinates = parsedCoords.data;
  } else if (summary) {
    cellCoordinates = {};
  }
  if (!cellCoordinates) return null;

  const base: RecordQueryBase = { cell_coordinates: cellCoordinates };
  if (runId) {
    base.run_id = runId;
  } else if (reportId) {
    base.report_id = reportId;
    const boardId = nonEmptyString(raw.board_id);
    if (boardId) base.board_id = boardId;
  } else if (query) {
    base.query = query;
  }

  // run_id 来源禁止同时传 time_override 或 org_filter
  if (!runId) {
    if (raw.time_override !== undefined) base.time_override = raw.time_override;
    if (raw.org_filter !== undefined) base.org_filter = raw.org_filter;
  }

  const metric = nonEmptyString(raw.metric);
  if (metric) base.metric = metric;
  const column = nonEmptyString(raw.column);
  if (column) base.column = column;
  if (
    typeof raw.bucket_idx === "number" &&
    Number.isInteger(raw.bucket_idx) &&
    raw.bucket_idx >= 0
  ) {
    base.bucket_idx = raw.bucket_idx;
  }
  if (summary) base.summary = true;
  const expectedAsOf = nonEmptyString(raw.expected_as_of);
  if (expectedAsOf) base.expected_as_of = expectedAsOf;

  return base;
}

export function extractRecordQueryInitialOptions(raw: unknown): RecordQueryInitialOptions {
  if (!isRecord(raw)) return {};
  const result: RecordQueryInitialOptions = {};
  if (typeof raw.search === "string" && raw.search.trim()) {
    result.search = raw.search;
  }
  const sort = recordSortSchema.safeParse(raw.sort);
  if (sort.success) result.sort = sort.data;
  if (typeof raw.offset === "number" && Number.isInteger(raw.offset) && raw.offset >= 0) {
    result.offset = Math.min(50_000, raw.offset);
  }
  if (
    typeof raw.limit === "number" &&
    Number.isInteger(raw.limit) &&
    raw.limit >= 1 &&
    raw.limit <= 100
  ) {
    result.limit = raw.limit;
  }
  return result;
}

export function extractRecordQueryBaseFromToolResult(
  result: ToolResult,
  hostContext?: Record<string, unknown>,
): RecordQueryBase | null {
  const toolInfo = isRecord(hostContext?.toolInfo) ? hostContext.toolInfo : undefined;
  const candidates: unknown[] = [
    result._meta?.arguments,
    result._meta?.query_args,
    result._meta?.input,
    result.structuredContent,
    toolInfo?.arguments,
    toolInfo?.input,
  ];
  for (const candidate of candidates) {
    const base = extractRecordQueryBase(candidate);
    if (base) return base;
  }
  return null;
}

export function buildInspectRecordsArgs(
  base: RecordQueryBase,
  options: InspectRecordsOptions,
): Record<string, unknown> {
  const args: Record<string, unknown> = {
    cell_coordinates: base.cell_coordinates,
    offset: Math.max(0, Math.min(50_000, Math.trunc(options.offset))),
    limit: Math.max(1, Math.min(100, Math.trunc(options.limit))),
  };
  if (base.run_id) args.run_id = base.run_id;
  else if (base.report_id) {
    args.report_id = base.report_id;
    if (base.board_id) args.board_id = base.board_id;
  } else if (base.query) {
    args.query = base.query;
  }

  if (!base.run_id) {
    if (base.time_override !== undefined) args.time_override = base.time_override;
    if (base.org_filter !== undefined) args.org_filter = base.org_filter;
  }
  if (base.metric) args.metric = base.metric;
  if (base.column) args.column = base.column;
  if (base.bucket_idx !== undefined) args.bucket_idx = base.bucket_idx;
  if (base.summary) args.summary = true;

  const expectedAsOf = base.expected_as_of ?? options.expectedAsOf;
  if (expectedAsOf) args.expected_as_of = expectedAsOf;

  const trimmedSearch = options.search?.trim();
  if (trimmedSearch) args.search = trimmedSearch;
  if (options.sort) args.sort = options.sort;

  return args;
}
