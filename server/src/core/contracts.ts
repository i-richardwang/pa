import { KernelError, PRESENTATION_ERROR_CODES } from "@pa/kernel";
import { APIError } from "better-auth";
import { z } from "zod";
import { AgentRequestError } from "../agent/index.ts";
import { KernelRequestError } from "../kernel/errors.ts";
import { isAbort } from "../kernel/execution.ts";
import { codeOfStatus, ForbiddenError, PlatformError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";
import { authErrorMessage, authStatusMessage } from "../protocol/auth_errors.ts";
import type { AppErrorPayload } from "../protocol/errors.ts";

const PRESENTATION_CODES: ReadonlySet<string> = new Set(PRESENTATION_ERROR_CODES);

export function adminOnly(p: Principal) {
  if (p.role !== "admin") throw new ForbiddenError();
}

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
    return { status, error: { code: codeOfStatus(status), message } };
  }
  if (e instanceof KernelError)
    return {
      status: 422,
      error: {
        code: "VALIDATION_ERROR",
        message: "分析单元未通过内核校验",
        diagnostics: e.diagnostics,
      },
    };
  if (e instanceof AgentRequestError)
    return { status: e.status, error: { code: e.code, message: e.message } };
  if (e instanceof PlatformError)
    return {
      status: e.status,
      error: {
        code:
          e instanceof KernelRequestError
            ? PRESENTATION_CODES.has(e.code)
              ? "VALIDATION_ERROR"
              : (e.code as AppErrorPayload["code"])
            : codeOfStatus(e.status),
        message: e.message,
        ...(e instanceof KernelRequestError &&
          e.diagnostics?.length && { diagnostics: e.diagnostics }),
      },
    };
  if (isAbort(e))
    return e.name === "TimeoutError"
      ? { status: 504, error: { code: "QUERY_TIMEOUT", message: "请求超时，请稍后重试" } }
      : { status: 499, error: { code: "ABORTED", message: "请求已取消" } };
  return { status: 500, error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" } };
}
