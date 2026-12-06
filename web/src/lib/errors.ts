import {
  type AppErrorCode,
  type AppErrorPayload,
  appErrorPayload,
  privateReportsConflictDetails,
  type PrivateReportsConflictDetails,
} from "@pa/semantic";

export type { AppErrorCode, AppErrorPayload };

const CODE_TO_STATUS: Record<AppErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  private_reports_on_shared_board: 409,
  LIMIT_EXCEEDED: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_ERROR: 500,
  QUERY_TIMEOUT: 504,
};

const STATUS_TO_CODE: Record<number, AppErrorCode> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  422: "LIMIT_EXCEEDED",
  429: "TOO_MANY_REQUESTS",
  504: "QUERY_TIMEOUT",
};

export class AppClientError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly details?: unknown;
  readonly diagnostics?: AppErrorPayload["diagnostics"];

  constructor(payload: AppErrorPayload, status?: number) {
    super(payload.message);
    this.name = "AppClientError";
    this.code = payload.code;
    this.status = status ?? CODE_TO_STATUS[payload.code];
    this.details = payload.details;
    this.diagnostics = payload.diagnostics;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readStatus(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.status === "number") return value.status;
  if (typeof value.statusCode === "number") return value.statusCode;
  return undefined;
}

export function parseAppErrorPayload(input: unknown): AppErrorPayload | null {
  if (input instanceof AppClientError) {
    return {
      code: input.code,
      message: input.message,
      ...(input.details !== undefined && { details: input.details }),
      ...(input.diagnostics !== undefined && { diagnostics: input.diagnostics }),
    };
  }
  if (input instanceof Error || !isRecord(input)) return null;

  const candidate = isRecord(input.error) ? input.error : input;
  const parsed = appErrorPayload.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function tryParseJsonPayload(
  message: string,
): { payload: AppErrorPayload; status?: number } | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const raw: unknown = JSON.parse(trimmed);
    const payload = parseAppErrorPayload(raw);
    return payload ? { payload, status: readStatus(raw) } : null;
  } catch {
    return null;
  }
}

export function normalizeAppError(
  error: unknown,
  fallbackMessage = "请求失败，请稍后重试",
): AppClientError {
  if (error instanceof AppClientError) return error;

  const direct = parseAppErrorPayload(error);
  if (direct) return new AppClientError(direct, readStatus(error));

  if (error instanceof Error) {
    const rec = error as unknown as Record<string, unknown>;
    for (const nested of [rec.data, rec.cause]) {
      const parsed = parseAppErrorPayload(nested);
      if (parsed) return new AppClientError(parsed, readStatus(nested) ?? readStatus(rec));
    }

    const fromJson = tryParseJsonPayload(error.message);
    if (fromJson) {
      return new AppClientError(fromJson.payload, fromJson.status ?? readStatus(rec));
    }

    const status = readStatus(rec) ?? 500;
    const code = STATUS_TO_CODE[status] ?? "INTERNAL_ERROR";
    return new AppClientError({ code, message: error.message || fallbackMessage }, status);
  }

  if (typeof error === "string" && error.trim().length > 0) {
    const fromJson = tryParseJsonPayload(error);
    if (fromJson) return new AppClientError(fromJson.payload, fromJson.status);
    return new AppClientError({ code: "INTERNAL_ERROR", message: error }, 500);
  }

  return new AppClientError({ code: "INTERNAL_ERROR", message: fallbackMessage }, 500);
}

function firstDetailMessage(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  for (const item of details) {
    if (isRecord(item) && typeof item.message === "string" && item.message.length > 0) {
      return item.message;
    }
  }
  return null;
}

export function getErrorMessage(error: unknown, fallbackMessage = "请求失败，请稍后重试"): string {
  const normalized = normalizeAppError(error, fallbackMessage);
  const firstDiagnostic = normalized.diagnostics?.[0]?.message;
  if (firstDiagnostic) return firstDiagnostic;
  if (normalized.code === "VALIDATION_ERROR") {
    const detail = firstDetailMessage(normalized.details);
    if (detail) return detail;
  }
  return normalized.message || fallbackMessage;
}

export function isUnauthorizedError(error: unknown): boolean {
  if (!error) return false;
  const normalized = normalizeAppError(error);
  return normalized.code === "UNAUTHORIZED" || normalized.status === 401;
}

export function isForbiddenError(error: unknown): boolean {
  if (!error) return false;
  const normalized = normalizeAppError(error);
  return normalized.code === "FORBIDDEN" || normalized.status === 403;
}

export function isConflictError(error: unknown): boolean {
  if (!error) return false;
  const normalized = normalizeAppError(error);
  return normalized.code === "CONFLICT" || normalized.status === 409;
}

export type PrivateReportPublication = PrivateReportsConflictDetails["reports"][number];

export function getPrivateReportsConflict(error: unknown): PrivateReportPublication[] | null {
  const { code, details } = normalizeAppError(error);
  if (code !== "private_reports_on_shared_board") return null;
  return privateReportsConflictDetails.safeParse(details).data?.reports ?? null;
}

export function errorText(error: unknown): string | null {
  if (!error || isUnauthorizedError(error)) return null;
  return getErrorMessage(error);
}
