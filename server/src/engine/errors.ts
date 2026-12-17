import type { PrivateReportsConflictDetails } from "@pa/semantic";
import type { Diagnostic } from "@pa/semantic";
import {
  ConflictError as PlatformConflictError,
  ForbiddenError,
  PlatformError,
  ValidationError as PlatformValidationError,
} from "../platform/errors.ts";

export {
  ForbiddenError,
  NotFoundError,
  PlatformError as EngineError,
  UnauthorizedError,
} from "../platform/errors.ts";

export class ValidationError extends PlatformValidationError {
  readonly diagnostics?: Diagnostic[];
  constructor(message: string, diagnostics?: Diagnostic[]) {
    super(message);
    this.diagnostics = diagnostics;
  }
  static at(diagnostic: Diagnostic): ValidationError {
    return new ValidationError(diagnostic.message, [diagnostic]);
  }
}
export class OrgScopeForbiddenError extends ForbiddenError {
  constructor() {
    super("当前账号没有覆盖所选数据的组织或部门权限，请联系管理员配置");
  }
}
export class LimitExceededError extends PlatformError {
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
export class QueryTimeoutError extends PlatformError {
  constructor() {
    super(504, "查询超时，请缩小时间范围、增加筛选或减少分组维度后重试");
  }
}
export class EngineClosedError extends PlatformError {
  constructor() {
    super(503, "查询引擎已关闭，请稍后重试");
  }
}
export class ConflictError extends PlatformConflictError {
  constructor(message = "文档版本已更新，请刷新获取最新修订号后再保存") {
    super(message);
  }
}
export class PrivateReportsConflictError extends ConflictError {
  readonly details: PrivateReportsConflictDetails;
  constructor(privateReports: PrivateReportsConflictDetails["reports"]) {
    super("共享看板包含私有报告");
    this.details = { reports: privateReports };
  }
}
