/** Request failure carrying the HTTP status that transports map it to. */
export class PlatformError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = new.target.name;
  }
}

export class ValidationError extends PlatformError {
  constructor(message: string) {
    super(400, message);
  }
}

export class UnauthorizedError extends PlatformError {
  constructor(message = "未登录或凭证已失效，请重新登录后重试") {
    super(401, message);
  }
}

export class ForbiddenError extends PlatformError {
  constructor(message = "当前账号无权执行此操作") {
    super(403, message);
  }
}

export class NotFoundError extends PlatformError {
  constructor(message: string) {
    super(404, message);
  }
}

export class ConflictError extends PlatformError {
  constructor(message: string) {
    super(409, message);
  }
}
