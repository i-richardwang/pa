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
}
export class ForbiddenError extends EngineError {
  constructor(message = "Access denied") {
    super(403, message);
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
    message = `Result contains ${actual} rows (limit ${limit})`,
  ) {
    super(422, message);
    this.limit = limit;
    this.actual = actual;
  }
}
export class QueryTimeoutError extends EngineError {
  constructor() {
    super(504, "Query timed out");
  }
}
export class UnauthorizedError extends EngineError {
  constructor() {
    super(401, "Authentication required");
  }
}
export class ConflictError extends EngineError {
  constructor(message = "Revision changed. Reload the document.") {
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
