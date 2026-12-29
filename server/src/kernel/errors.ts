import {
  defaultDisposition,
  diagnostic,
  KernelError,
  type DiagnosticDisposition,
  type KernelDiagnostic,
  type PlottableMeasureInfo,
  type PresentationCapabilities,
  type PresentationErrorCode,
  type PresentationVerdict,
} from "@pa/kernel";
import { z } from "zod";
import { codeOfStatus, PlatformError } from "../platform/errors.ts";

export type KernelErrorCode =
  | "VALIDATION_ERROR"
  | PresentationErrorCode
  | "FORBIDDEN"
  | "PII_UNAUTHORIZED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "STALE_PUBLICATION"
  | "TOO_MANY_REQUESTS"
  | "QUERY_TIMEOUT"
  | "KERNEL_DIAGNOSTICS";

const TERMINAL_ERROR_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "PII_UNAUTHORIZED",
  "INTERNAL_ERROR",
]);

const STOP_ACTION =
  "停止该受限部分的查询，向用户清晰说明权限或治理限制并中性提示核对权限；禁止编数，禁止未经同意擅自改查其他组织或无关替代指标。若用户同句还明确询问了其他已授权子项，可仅返回已授权子项并对无权部分明确拒答。";
const RETRY_ACTION =
  "请按 diagnostics[].suggestion 在保持原问题含义的前提下修正后继续推进；若改动会影响统计口径须先征得用户同意，不要对多行原始结果做人工心算。";
const RETRY_LATER_ACTION =
  "服务繁忙或暂不可用，与入参无关：不要修改入参，稍后原样重试一次；仍失败则停止并向用户如实说明。";
const NARROW_ACTION =
  "查询超出时间预算：请缩小时间范围、减少分组维度或增加筛选条件后重试，不要原样重试。";
const NOT_FOUND_ACTION =
  "请核对目标 ID，或先调用 catalog 确认当前可见的视图、指标与看板；若是已过期的 run_id，请重新运行 query 或 explain。";
const CONFLICT_ACTION =
  "目标状态已变化或与当前约束冲突，请按上述原因重新读取最新状态（如调用 catalog 的 inspect）或调整操作后再试。";
const STALE_ACTION =
  "数据已发布新版本：请用 query 重新计算最新结果，再基于新的 run_id 查看明细或继续操作。";
const REPIN_ACTION = '请用 query 传 pin_mode: "latest" 重跑，或在看板中升级该视图后再继续。';
const FORMULA_SCHEMA_PATHS = new Set(["steps", "aggregate", "inline", "output"]);

function isMissingValue(issue: z.core.$ZodIssue): boolean {
  return (
    (issue.code === "invalid_type" && /\bundefined\b/.test(issue.message)) ||
    (issue.code === "invalid_union" &&
      issue.errors.every((branch) => branch.every((sub) => isMissingValue(sub))))
  );
}

/** True when a Zod failure actually occurred inside a custom formula field (including union branches). */
function hasFormulaIssue(issues: readonly z.core.$ZodIssue[]): boolean {
  return issues.some((issue) => {
    if (issue.path.some((part) => FORMULA_SCHEMA_PATHS.has(String(part)))) {
      return !(issue.path.length === 1 && isMissingValue(issue));
    }
    if (issue.code !== "invalid_union") return false;
    return issue.errors.some(
      (branch) =>
        !branch.some((sub) => sub.code === "unrecognized_keys" && sub.path.length === 0) &&
        hasFormulaIssue(branch),
    );
  });
}

/**
 * Request failure with a stable machine code; `diagnostics` carry kernel self-healing hints. The
 * message is shown to people as it stands, so what only a tool caller can do goes to `nextAction`.
 */
export class KernelRequestError extends PlatformError {
  readonly code: KernelErrorCode;
  readonly diagnostics?: KernelDiagnostic[];
  readonly nextAction?: string;
  readonly runId?: string;
  readonly plottableMeasures?: PlottableMeasureInfo[];
  constructor(
    status: number,
    code: KernelErrorCode,
    message: string,
    diagnostics?: KernelDiagnostic[],
    nextAction?: string,
    extras?: { runId?: string; plottableMeasures?: PlottableMeasureInfo[] },
  ) {
    super(status, message);
    this.code = code;
    this.diagnostics = diagnostics;
    this.nextAction = nextAction;
    this.runId = extras?.runId;
    this.plottableMeasures = extras?.plottableMeasures;
  }
}

export const kernelErrors = {
  validation: (message: string, diagnostics?: KernelDiagnostic[], nextAction?: string) =>
    new KernelRequestError(400, "VALIDATION_ERROR", message, diagnostics, nextAction),
  forbidden: (message: string, diagnostics?: KernelDiagnostic[]) =>
    new KernelRequestError(403, "FORBIDDEN", message, diagnostics),
  pii: () =>
    new KernelRequestError(403, "PII_UNAUTHORIZED", "当前账号未获该指标所需的逐人明细权限"),
  notFound: (message: string, nextAction = NOT_FOUND_ACTION) =>
    new KernelRequestError(404, "NOT_FOUND", message, undefined, nextAction),
  conflict: (message: string, nextAction = CONFLICT_ACTION) =>
    new KernelRequestError(409, "CONFLICT", message, undefined, nextAction),
  /** A view whose pinned logic or data can no longer be replayed as it was. */
  unreplayable: (message: string) =>
    new KernelRequestError(409, "CONFLICT", message, undefined, REPIN_ACTION),
  stale: () =>
    new KernelRequestError(
      409,
      "STALE_PUBLICATION",
      "数据已更新，这个结果是用较早的数据算的，请重新查询后再看明细",
      undefined,
      STALE_ACTION,
    ),
  diagnostics: (message: string, diagnostics: KernelDiagnostic[]) =>
    new KernelRequestError(422, "KERNEL_DIAGNOSTICS", message, diagnostics),
  presentation: (
    verdict: Extract<PresentationVerdict, { status: "invalid" }>,
    capabilities: PresentationCapabilities,
    runId?: string,
  ) => {
    const reuse = runId
      ? `计算结果已保存（run_id: "${runId}"），可直接调用 query({ from: "${runId}", presentation: ... }) 调整展示方式而无需重算。`
      : "";
    const suggestion = reuse ? `${verdict.suggestion}。${reuse}` : verdict.suggestion;
    const nextAction =
      verdict.disposition === "ask_user"
        ? `请按 diagnostics[].suggestion 向用户说明可选指标或展示方式，等用户选择后再继续，不要替用户决定。${reuse}`
        : `请按 diagnostics[].suggestion 修正 presentation 后重试。${reuse}`;
    return new KernelRequestError(
      422,
      verdict.code,
      verdict.message,
      [
        diagnostic(
          "PARAM_INVALID",
          "presentation",
          verdict.message,
          suggestion,
          verdict.disposition,
        ),
      ],
      nextAction,
      {
        ...(runId && { runId }),
        plottableMeasures: capabilities.plottable_measures,
      },
    );
  },
  busy: () => new KernelRequestError(429, "TOO_MANY_REQUESTS", "当前分析请求过多，请稍后重试"),
  timeout: (timeoutMs: number) =>
    new KernelRequestError(
      504,
      "QUERY_TIMEOUT",
      `查询超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成，已中止；请缩小时间范围或减少分组维度后重试`,
    ),
};

/** `retry_later` is a transient capacity failure: the same call may succeed unchanged. */
type ErrorDisposition = DiagnosticDisposition | "retry_later";

export interface DescribedKernelError {
  code: string;
  disposition: ErrorDisposition;
  next_action: string;
  message: string;
  diagnostics?: KernelDiagnostic[];
  run_id?: string;
  plottable_measures?: PlottableMeasureInfo[];
}

function normalizeDiagnostics(diagnostics: KernelDiagnostic[]): KernelDiagnostic[] {
  return diagnostics.map((d) => ({
    ...d,
    disposition: d.disposition ?? defaultDisposition(d.code),
  }));
}

const guidance = {
  stop_and_explain: {
    next_action: STOP_ACTION,
    message: "请求触发权限或治理边界限制，无法按当前范围继续执行",
  },
  ask_user: {
    next_action:
      "请按 diagnostics[].suggestion 向用户说明可选方案，等用户选择后再继续，不要替用户决定。",
    message: "这次调整会改变分析含义，需要用户选择",
  },
  retry_with_fix: {
    next_action: RETRY_ACTION,
    message: "请求未通过内核校验，请按 diagnostics[].suggestion 修正后继续",
  },
} satisfies Record<DiagnosticDisposition, { next_action: string; message: string }>;

function diagnosticsDisposition(normalized: KernelDiagnostic[]): DiagnosticDisposition {
  if (normalized.some((d) => d.disposition === "stop_and_explain")) return "stop_and_explain";
  if (normalized.some((d) => d.disposition === "ask_user")) return "ask_user";
  return "retry_with_fix";
}

export function describeDiagnosticsFailure(diagnostics: KernelDiagnostic[]): DescribedKernelError {
  const normalized = normalizeDiagnostics(diagnostics);
  const disposition = diagnosticsDisposition(normalized);
  return {
    code: "KERNEL_DIAGNOSTICS",
    disposition,
    ...guidance[disposition],
    diagnostics: normalized,
  };
}

export function describeKernelError(error: unknown): DescribedKernelError {
  if (error instanceof KernelRequestError && error.code === "TOO_MANY_REQUESTS")
    return {
      code: error.code,
      disposition: "retry_later",
      next_action: RETRY_LATER_ACTION,
      message: error.message,
    };
  if (error instanceof KernelRequestError && error.code === "QUERY_TIMEOUT")
    return {
      code: error.code,
      disposition: "retry_with_fix",
      next_action: NARROW_ACTION,
      message: error.message,
    };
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
        error.nextAction ??
        (disposition !== "retry_with_fix" || normalized?.length
          ? guidance[disposition].next_action
          : "请按上述报错原因调整参数或重新运行后再继续。"),
      message: error.message,
      ...(normalized && { diagnostics: normalized }),
      ...(error.runId && { run_id: error.runId }),
      ...(error.plottableMeasures && { plottable_measures: error.plottableMeasures }),
    };
  }
  if (error instanceof KernelError) return describeDiagnosticsFailure(error.diagnostics);
  if (error instanceof z.ZodError) {
    const needsGuide = hasFormulaIssue(error.issues);
    return {
      code: "VALIDATION_ERROR",
      disposition: "retry_with_fix",
      next_action: needsGuide
        ? "请按上述参数路径修正入参；编写自定义公式、aggregate 或 steps 语法不确定时，先调用 catalog({ include_guide: true }) 查阅语法手册。"
        : "请按上述参数路径与约束修正工具入参后重试。",
      message: error.issues.map((i) => `${i.path.join(".") || "输入"}：${i.message}`).join("；"),
    };
  }
  if (error instanceof PlatformError && [401, 403].includes(error.status))
    return {
      code: codeOfStatus(error.status),
      disposition: "stop_and_explain",
      next_action: STOP_ACTION,
      message: error.message,
    };
  if (error instanceof PlatformError && [429, 503].includes(error.status))
    return {
      code: codeOfStatus(error.status),
      disposition: "retry_later",
      next_action: RETRY_LATER_ACTION,
      message: error.message,
    };
  if (error instanceof PlatformError)
    return {
      code: codeOfStatus(error.status),
      disposition: "retry_with_fix",
      next_action:
        error.status === 404
          ? "请检查目标 ID 或先调用 catalog 确认可见对象后重试。"
          : "请检查入参并调整后重试。",
      message: error.message,
    };
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return {
      code: error.code,
      disposition: [401, 403].includes(error.status) ? "stop_and_explain" : "retry_with_fix",
      next_action: [401, 403].includes(error.status) ? STOP_ACTION : "请检查入参并调整后重试。",
      message: error.message,
    };
  }
  return {
    code: "INTERNAL_ERROR",
    disposition: "stop_and_explain",
    next_action: "服务暂时不可用，请停止重试并向用户如实说明。",
    message: "服务暂时不可用",
  };
}
