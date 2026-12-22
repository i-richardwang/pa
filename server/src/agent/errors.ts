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

export const turnEnds = {
  cancelled: () => new TurnEnd("cancelled", "ABORTED", "已停止生成"),
  interrupted: () => new TurnEnd("failed", "INTERRUPTED", "服务重启或连接异常导致任务中断"),
  permissionChanged: () =>
    new TurnEnd("failed", "PERMISSION_CHANGED", "账号权限已变更，本轮已停止，请重新提问"),
  stepLimit: (steps: number) =>
    new TurnEnd("failed", "STEP_LIMIT", `本轮已达到 ${steps} 步上限，请缩小问题范围后继续`),
  emptyReply: () => new TurnEnd("failed", "EMPTY_REPLY", "模型没有给出回复，请重试"),
  truncatedReply: () =>
    new TurnEnd("failed", "REPLY_TRUNCATED", "回复超过模型输出长度上限，内容不完整"),
};

/** Whether re-resolving a principal failed because the account lost access, not from a fault. */
export function isAccessRevoked(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("status" in error) return error.status === 401 || error.status === 403;
  return error.name === "UnauthorizedError" || error.name === "ForbiddenError";
}
