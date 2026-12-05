import { expect, test } from "bun:test";
import {
  AppClientError,
  errorText,
  getErrorMessage,
  isConflictError,
  isForbiddenError,
  isUnauthorizedError,
  normalizeAppError,
} from "./errors.ts";

test("规范化服务端 describeError 包装结构与扁平 AppErrorPayload", () => {
  const fromDescribe = normalizeAppError({
    status: 400,
    error: {
      code: "VALIDATION_ERROR",
      message: "请求字段无效",
      details: [{ field: "name", message: "名称不能为空" }],
    },
  });
  expect(fromDescribe).toBeInstanceOf(AppClientError);
  expect(fromDescribe.status).toBe(400);
  expect(fromDescribe.code).toBe("VALIDATION_ERROR");
  expect(getErrorMessage(fromDescribe)).toBe("名称不能为空");

  const withDiagnostics = normalizeAppError({
    code: "VALIDATION_ERROR",
    message: "查询校验失败",
    diagnostics: [
      { code: "unknown_member", field: "metrics[0]", message: "未知指标", suggestion: "请检查" },
    ],
  });
  expect(getErrorMessage(withDiagnostics)).toBe("未知指标");

  const conflict = normalizeAppError({
    code: "CONFLICT",
    message: "Revision changed. Reload the document.",
  });
  expect(conflict.status).toBe(409);
  expect(isConflictError(conflict)).toBe(true);
  expect(isForbiddenError(conflict)).toBe(false);
  expect(isUnauthorizedError(conflict)).toBe(false);
});

test("规范化 Server Function 序列化到 Error.message 的 JSON 载荷", () => {
  const err = new Error(
    JSON.stringify({
      code: "UNAUTHORIZED",
      message: "Authentication required",
    }),
  );
  const normalized = normalizeAppError(err);
  expect(normalized.status).toBe(401);
  expect(normalized.code).toBe("UNAUTHORIZED");
  expect(isUnauthorizedError(err)).toBe(true);
  expect(errorText(err)).toBeNull();
});

test("普通错误与未知值返回可读文案", () => {
  expect(errorText(null)).toBeNull();
  expect(errorText(new Error("网络超时"))).toBe("网络超时");
  expect(getErrorMessage(undefined, "默认提示")).toBe("默认提示");
});
