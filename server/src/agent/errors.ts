import { KernelError } from "@pa/kernel/protocol";
import type { AppErrorCode } from "../protocol/errors.ts";
import type { TurnStatus } from "../protocol/agent.ts";

/** A request the agent refuses before any turn runs, with the HTTP status it answers. */
export class AgentRequestError extends Error {
  readonly status: number;
  readonly code: AppErrorCode;
  constructor(status: number, code: AppErrorCode, message: string) {
    super(message);
    this.name = "AgentRequestError";
    this.status = status;
    this.code = code;
  }
}

/** How a turn ended other than with its brief; also the reason its signal aborts with. */
export class TurnEnd extends Error {
  readonly status: Extract<TurnStatus, "failed" | "cancelled">;
  readonly code: string;
  constructor(status: TurnEnd["status"], code: string, message: string) {
    super(message);
    this.name = "TurnEnd";
    this.status = status;
    this.code = code;
  }
}

/** Said alike whether the host or the model service found the conversation too long. */
export const CONTEXT_OVERFLOW = "当前对话过长，请开启新对话";

export const turnEnds = {
  cancelled: () => new TurnEnd("cancelled", "ABORTED", "已停止生成"),
  interrupted: () => new TurnEnd("failed", "INTERRUPTED", "服务刚刚重启，回答中断了"),
  permissionChanged: () =>
    new TurnEnd("failed", "PERMISSION_CHANGED", "账号权限刚刚变更，这次回答已停止"),
  stepLimit: (steps: number) =>
    new TurnEnd("failed", "STEP_LIMIT", `分析了 ${steps} 步还没有得出结论，请缩小问题范围`),
  emptyReply: () => new TurnEnd("failed", "EMPTY_REPLY", "没有得到回答"),
  truncatedReply: () =>
    new TurnEnd("failed", "REPLY_TRUNCATED", "回答太长，没有写完，请缩小问题范围"),
  contextOverflow: () => new TurnEnd("failed", "CONTEXT_OVERFLOW", CONTEXT_OVERFLOW),
};

/** Whether re-resolving a principal failed because the account lost access, not from a fault. */
export function isAccessRevoked(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("status" in error) return error.status === 401 || error.status === 403;
  return error.name === "UnauthorizedError" || error.name === "ForbiddenError";
}

/**
 * Whether a card was refused because its reader, its governance or the card itself is gone, not
 * because reading it failed.
 */
export function isCardRefused(error: unknown): boolean {
  if (error instanceof KernelError) return true;
  return (
    error instanceof Error && "status" in error && [403, 404, 409].includes(Number(error.status))
  );
}
