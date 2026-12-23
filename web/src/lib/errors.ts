import {
  type AppErrorCode,
  type AppErrorPayload,
  AppErrorPayloadSchema,
} from "@pa/server/console-protocol";

export type { AppErrorCode, AppErrorPayload };

const CODE_TO_STATUS: Record<AppErrorCode, number> = {
  PII_UNAUTHORIZED: 403,
  STALE_PUBLICATION: 409,
  KERNEL_DIAGNOSTICS: 422,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SESSION_BUSY: 409,
  HANDOFF_UNAVAILABLE: 409,
  LIMIT_EXCEEDED: 413,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
  QUERY_TIMEOUT: 504,
  ABORTED: 499,
};

const STATUS_TO_CODE: Record<number, AppErrorCode> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "LIMIT_EXCEEDED",
  415: "VALIDATION_ERROR",
  422: "VALIDATION_ERROR",
  429: "TOO_MANY_REQUESTS",
  499: "ABORTED",
  503: "SERVICE_UNAVAILABLE",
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

/** What Chrome, Safari and Firefox say when a request never reached the server. */
const UNREACHED_RE = /^(?:Failed to fetch|Load failed|NetworkError\b.*)$/;
const UNREACHED_MESSAGE = "网络连接失败，请检查网络后重试";

/** Every message written for people here is Chinese; the rest, and any page, come from elsewhere. */
const isForPeople = (message: string) =>
  /\p{Script=Han}/u.test(message) && !/<[a-z!/]/i.test(message);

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
  const parsed = AppErrorPayloadSchema.safeParse(candidate);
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

    if (error instanceof TypeError && UNREACHED_RE.test(error.message))
      return new AppClientError({ code: "INTERNAL_ERROR", message: UNREACHED_MESSAGE }, 500);

    const status = readStatus(rec) ?? 500;
    const code = STATUS_TO_CODE[status] ?? "INTERNAL_ERROR";
    const message = isForPeople(error.message) ? error.message : fallbackMessage;
    return new AppClientError({ code, message }, status);
  }

  if (typeof error === "string" && error.trim().length > 0) {
    const fromJson = tryParseJsonPayload(error);
    if (fromJson) return new AppClientError(fromJson.payload, fromJson.status);
    const message = isForPeople(error) ? error : fallbackMessage;
    return new AppClientError({ code: "INTERNAL_ERROR", message }, 500);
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

export function errorText(error: unknown): string | null {
  if (!error || isUnauthorizedError(error)) return null;
  return getErrorMessage(error);
}
