import { KernelError, type KernelDiagnostic } from "@pa/kernel";
import { z } from "zod";
import { EngineError } from "../engine/errors.ts";

export type KernelErrorCode =
  | "VALIDATION_ERROR"
  | "FORBIDDEN"
  | "PII_UNAUTHORIZED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "STALE_PUBLICATION"
  | "KERNEL_DIAGNOSTICS";

/** Request failure with a stable machine code; `diagnostics` carry kernel self-healing hints. */
export class KernelRequestError extends EngineError {
  readonly code: KernelErrorCode;
  readonly diagnostics?: KernelDiagnostic[];
  constructor(
    status: number,
    code: KernelErrorCode,
    message: string,
    diagnostics?: KernelDiagnostic[],
  ) {
    super(status, message);
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export const kernelErrors = {
  validation: (message: string, diagnostics?: KernelDiagnostic[]) =>
    new KernelRequestError(400, "VALIDATION_ERROR", message, diagnostics),
  forbidden: (message: string, diagnostics?: KernelDiagnostic[]) =>
    new KernelRequestError(403, "FORBIDDEN", message, diagnostics),
  pii: () =>
    new KernelRequestError(
      403,
      "PII_UNAUTHORIZED",
      "当前账号没有实名明细下钻权限，无法查看逐人记录",
    ),
  notFound: (message: string) => new KernelRequestError(404, "NOT_FOUND", message),
  conflict: (message: string) => new KernelRequestError(409, "CONFLICT", message),
  stale: (runVersion: string, activeVersion: string) =>
    new KernelRequestError(
      409,
      "STALE_PUBLICATION",
      `该结果基于数据版本 ${runVersion}，当前已发布 ${activeVersion}；请重新运行分析后再下钻`,
    ),
  diagnostics: (message: string, diagnostics: KernelDiagnostic[]) =>
    new KernelRequestError(422, "KERNEL_DIAGNOSTICS", message, diagnostics),
};

export function describeKernelError(error: unknown): {
  code: string;
  message: string;
  diagnostics?: KernelDiagnostic[];
} {
  if (error instanceof KernelRequestError)
    return {
      code: error.code,
      message: error.message,
      ...(error.diagnostics && { diagnostics: error.diagnostics }),
    };
  if (error instanceof KernelError)
    return {
      code: "KERNEL_DIAGNOSTICS",
      message: "分析单元未通过内核校验",
      diagnostics: error.diagnostics,
    };
  if (error instanceof z.ZodError)
    return {
      code: "VALIDATION_ERROR",
      message: error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
    };
  if (error instanceof EngineError)
    return { code: error.status === 404 ? "NOT_FOUND" : "REQUEST_FAILED", message: error.message };
  return { code: "INTERNAL_ERROR", message: "服务暂时不可用" };
}
