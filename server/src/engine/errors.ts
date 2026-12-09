import type { PrivateReportsConflictDetails } from "@pa/semantic";
import type { Diagnostic } from "@pa/semantic";

export class EngineError extends Error {
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = new.target.name;
  }
  readonly status: number;
}
export class ValidationError extends EngineError {
  readonly diagnostics?: Diagnostic[];
  constructor(message: string, diagnostics?: Diagnostic[]) {
    super(400, message);
    this.diagnostics = diagnostics;
  }
  static at(diagnostic: Diagnostic): ValidationError {
    return new ValidationError(diagnostic.message, [diagnostic]);
  }
}
export class ForbiddenError extends EngineError {
  constructor(message = "当前账号无权执行此操作") {
    super(403, message);
  }
}
export class OrgScopeForbiddenError extends ForbiddenError {
  constructor() {
    super("当前账号没有覆盖所选数据的组织或部门权限，请联系管理员配置");
  }
}
export class NotFoundError extends EngineError {
  constructor(message: string) {
    super(404, message);
  }
}
export class LimitExceededError extends EngineError {
  readonly limit: number;
  readonly actual: number;
  constructor(
    limit: number,
    actual: number,
    message = `查询结果共 ${actual} 行，超出上限（${limit} 行），请增加筛选、减少分组维度，或设置 sort.limit.count`,
  ) {
    super(422, message);
    this.limit = limit;
    this.actual = actual;
  }
}
export class QueryTimeoutError extends EngineError {
  constructor() {
    super(504, "查询超时，请缩小时间范围、增加筛选或减少分组维度后重试");
  }
}
export class EngineClosedError extends EngineError {
  constructor() {
    super(503, "查询引擎已关闭，请稍后重试");
  }
}
export class UnauthorizedError extends EngineError {
  constructor() {
    super(401, "未登录或凭证已失效，请重新登录后重试");
  }
}
export class ConflictError extends EngineError {
  constructor(message = "文档版本已更新，请刷新获取最新修订号后再保存") {
    super(409, message);
  }
}
export class PrivateReportsConflictError extends ConflictError {
  readonly details: PrivateReportsConflictDetails;
  constructor(privateReports: PrivateReportsConflictDetails["reports"]) {
    super("共享看板包含私有报告");
    this.details = { reports: privateReports };
  }
}
