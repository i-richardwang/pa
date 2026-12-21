import {
  defaultDisposition,
  KernelError,
  type DiagnosticDisposition,
  type KernelDiagnostic,
} from "@pa/kernel";
import { z } from "zod";
import { PlatformError } from "../platform/errors.ts";

export type KernelErrorCode =
  | "VALIDATION_ERROR"
  | "FORBIDDEN"
  | "PII_UNAUTHORIZED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "STALE_PUBLICATION"
  | "KERNEL_DIAGNOSTICS";

const TERMINAL_ERROR_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "PII_UNAUTHORIZED",
  "INTERNAL_ERROR",
]);

const STOP_ACTION =
  "停止该受限部分的查询，向用户清晰说明权限或治理限制并中性提示核对权限；禁止编数，禁止未经同意擅自改查其他组织或无关替代指标。若用户同句还明确询问了其他已授权子项，可仅返回已授权子项并对无权部分明确拒答。";
const RETRY_ACTION =
  "请按 diagnostics[].suggestion 修正分析定义或改用合法统计口径后继续推进；不要对多行原始结果做人工心算。";

/** Request failure with a stable machine code; `diagnostics` carry kernel self-healing hints. */
export class KernelRequestError extends PlatformError {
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

export interface DescribedKernelError {
  code: string;
  disposition: DiagnosticDisposition;
  next_action: string;
  message: string;
  diagnostics?: KernelDiagnostic[];
}

export function normalizeDiagnostics(diagnostics: KernelDiagnostic[]): KernelDiagnostic[] {
  return diagnostics.map((d) => ({
    ...d,
    disposition: d.disposition ?? defaultDisposition(d.code),
  }));
}

export function diagnosticsDisposition(diagnostics: KernelDiagnostic[]): DiagnosticDisposition {
  return diagnostics.some(
    (d) => (d.disposition ?? defaultDisposition(d.code)) === "stop_and_explain",
  )
    ? "stop_and_explain"
    : "retry_with_fix";
}

export function describeDiagnosticsFailure(diagnostics: KernelDiagnostic[]): DescribedKernelError {
  const normalized = normalizeDiagnostics(diagnostics);
  const disposition = diagnosticsDisposition(normalized);
  return {
    code: "KERNEL_DIAGNOSTICS",
    disposition,
    next_action: disposition === "stop_and_explain" ? STOP_ACTION : RETRY_ACTION,
    message:
      disposition === "stop_and_explain"
        ? "请求触发权限或治理边界限制，无法按当前范围继续执行"
        : "分析单元未通过内核校验，可按 diagnostics[].suggestion 修正后继续推进",
    diagnostics: normalized,
  };
}

export function describeKernelError(error: unknown): DescribedKernelError {
  if (error instanceof KernelRequestError) {
    const normalized = error.diagnostics ? normalizeDiagnostics(error.diagnostics) : undefined;
    const disposition: DiagnosticDisposition = TERMINAL_ERROR_CODES.has(error.code)
      ? "stop_and_explain"
      : normalized?.length
        ? diagnosticsDisposition(normalized)
        : "retry_with_fix";
    return {
      code: error.code,
      disposition,
      next_action:
        disposition === "stop_and_explain"
          ? STOP_ACTION
          : normalized?.length
            ? RETRY_ACTION
            : "请按上述报错原因调整参数或重新运行后再继续。",
      message: error.message,
      ...(normalized && { diagnostics: normalized }),
    };
  }
  if (error instanceof KernelError) return describeDiagnosticsFailure(error.diagnostics);
  if (error instanceof z.ZodError)
    return {
      code: "VALIDATION_ERROR",
      disposition: "retry_with_fix",
      next_action: "请按上述参数路径与约束修正工具入参后重试。",
      message: error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
    };
  if (error instanceof PlatformError && [401, 403].includes(error.status))
    return {
      code: error.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
      disposition: "stop_and_explain",
      next_action: STOP_ACTION,
      message: error.message,
    };
  if (error instanceof PlatformError)
    return {
      code: error.status === 404 ? "NOT_FOUND" : "REQUEST_FAILED",
      disposition: "retry_with_fix",
      next_action:
        error.status === 404
          ? "请检查目标 ID 或先调用 catalog 确认可见对象后重试。"
          : "请检查入参并调整后重试。",
      message: error.message,
    };
  return {
    code: "INTERNAL_ERROR",
    disposition: "stop_and_explain",
    next_action: "服务暂时不可用，请停止重试并向用户如实说明。",
    message: "服务暂时不可用",
  };
}
