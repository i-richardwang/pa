const OTP_ERROR = "验证码有误或已过期，请重试";
const AUTH_ERROR_MESSAGES: Record<string, string> = {
  MAIL_UNAVAILABLE: "邮件服务暂时不可用，请稍后重试",
  INVALID_OTP: OTP_ERROR,
  OTP_EXPIRED: OTP_ERROR,
  TOO_MANY_ATTEMPTS: OTP_ERROR,
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不正确",
  INVALID_PASSWORD: "邮箱或密码不正确",
  USER_NOT_FOUND: "邮箱或密码不正确",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "该邮箱已被注册，请改用其他邮箱",
  INVALID_EMAIL: "请输入有效的邮箱地址",
  EMAIL_NOT_VERIFIED: "请先验证邮箱后再登录",
  YOU_ARE_NOT_ALLOWED_TO_CREATE_USERS: "当前账号无权创建用户",
  INVALID_ROLE_TYPE: "用户角色无效",
  YOU_ARE_NOT_ALLOWED_TO_SET_NON_EXISTENT_VALUE: "所选用户角色不存在",
  PASSWORD_TOO_SHORT: "密码太短，请换一个更长的",
  PASSWORD_TOO_LONG: "密码太长，请换一个更短的",
  SESSION_EXPIRED: "登录已过期，请重新登录",
  SESSION_NOT_FRESH: "请重新登录后再执行此操作",
  UNAUTHORIZED_SESSION: "登录状态无效，请重新登录",
  UNAUTHORIZED: "请重新登录后再试",
  INVALID_ORIGIN: "请求来源未获授权",
  BANNED_USER: "该账号已被停用，请联系管理员",
  TOO_MANY_REQUESTS: "请求次数过多，请稍后重试",
  NAME_REQUIRED: "请填写 API 密钥名称",
  INVALID_NAME_LENGTH: "名称最多 32 个字",
  EXPIRES_IN_IS_TOO_SMALL: "API 密钥有效期过短",
  EXPIRES_IN_IS_TOO_LARGE: "API 密钥有效期过长",
  KEY_DISABLED_EXPIRATION: "当前配置不支持自定义 API 密钥有效期",
  invalid_request: "授权请求无效，请从客户端重新连接",
  invalid_signature: "授权请求签名无效或已过期，请从客户端重新连接",
  invalid_client: "授权客户端无效，请从客户端重新连接",
  invalid_scope: "请求的授权范围无效，请从客户端重新连接",
  access_denied: "授权请求已被拒绝",
  not_found: "授权客户端不可用",
};

const AUTH_STATUS_MESSAGES: Record<number, string> = {
  400: "请求有误，请刷新后重试",
  401: "请重新登录后再试",
  403: "当前账号无权执行此操作",
  404: "没有找到对应的账号信息",
  409: "账号信息刚被改过，请刷新后重试",
  413: "提交的内容过大",
  422: "填写的内容有误，请检查后重试",
  429: "请求次数过多，请稍后重试",
};

/** Chinese message for a Better Auth error code, when one is known. */
export function authErrorMessage(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(AUTH_ERROR_MESSAGES, code)
    ? AUTH_ERROR_MESSAGES[code]
    : undefined;
}

export function authStatusMessage(status: number | undefined): string | undefined {
  return status !== undefined && Object.hasOwn(AUTH_STATUS_MESSAGES, status)
    ? AUTH_STATUS_MESSAGES[status]
    : undefined;
}
