import {
  authErrorMessage,
  authStatusMessage,
  type AppErrorCode,
  type AppErrorPayload,
} from "@pa/kernel/protocol";
import { KernelError } from "@pa/kernel";
import { APIError } from "better-auth";
import { z } from "zod";
import { KernelRequestError } from "../kernel/errors.ts";
import { ForbiddenError, PlatformError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";

export function adminOnly(p: Principal) {
  if (p.role !== "admin") throw new ForbiddenError();
}

const CODES: Record<number, AppErrorCode> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "LIMIT_EXCEEDED",
  415: "VALIDATION_ERROR",
  422: "VALIDATION_ERROR",
  429: "TOO_MANY_REQUESTS",
  503: "SERVICE_UNAVAILABLE",
};

const diagnosticsOf = (
  diagnostics: readonly { code: string; message: string; suggestion: string }[],
) => diagnostics.map(({ code, message, suggestion }) => ({ code, message, suggestion }));

/** Maps any request failure to its HTTP status and the console's error payload. */
export function describeError(e: unknown): { status: number; error: AppErrorPayload } {
  if (e instanceof z.ZodError)
    return {
      status: 400,
      error: {
        code: "VALIDATION_ERROR",
        message: "请求字段无效",
        details: e.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      },
    };
  if (e instanceof APIError && e.statusCode >= 400 && e.statusCode < 500) {
    const code = e.body?.error ?? e.body?.code;
    const status = code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" ? 409 : e.statusCode;
    const message =
      authErrorMessage(code) ?? authStatusMessage(status) ?? "认证请求失败，请检查请求后重试";
    return { status, error: { code: CODES[status] ?? "INTERNAL_ERROR", message } };
  }
  if (e instanceof KernelError)
    return {
      status: 422,
      error: {
        code: "VALIDATION_ERROR",
        message: "分析单元未通过内核校验",
        diagnostics: diagnosticsOf(e.diagnostics),
      },
    };
  if (e instanceof PlatformError)
    return {
      status: e.status,
      error: {
        code: CODES[e.status] ?? "INTERNAL_ERROR",
        message: e.message,
        ...(e instanceof KernelRequestError &&
          e.diagnostics?.length && { diagnostics: diagnosticsOf(e.diagnostics) }),
      },
    };
  return { status: 500, error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" } };
}
