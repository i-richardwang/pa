import assert from "node:assert/strict";
import { test } from "node:test";
import { KernelError } from "@pa/kernel";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { PlatformError, UnauthorizedError, ValidationError } from "@pa/server/errors";
import { z } from "zod";
import { getErrorMessage, normalizeAppError, parseAppErrorPayload } from "../lib/errors.ts";
import { serializeBusinessError } from "./errors.ts";
import { updateBoardRequest } from "@pa/server/kernel";
import { validate } from "./inputs.ts";

test("serialized server errors keep their business code, status and kernel diagnostics", () => {
  const diagnostics = [
    {
      code: "REFERENCE_UNKNOWN" as const,
      node_id: "",
      message: "认证单元「missing」不存在",
      suggestion: "先查看可用的认证单元",
      disposition: "retry_with_fix" as const,
    },
  ];
  for (const [error, status, payload] of [
    [
      new UnauthorizedError(),
      401,
      { code: "UNAUTHORIZED", message: "未登录或凭证已失效，请重新登录后重试" },
    ],
    [new ValidationError("无效输入"), 400, { code: "VALIDATION_ERROR", message: "无效输入" }],
    [
      new PlatformError(503, "未配置内置智能体模型"),
      503,
      { code: "SERVICE_UNAVAILABLE", message: "未配置内置智能体模型" },
    ],
    [
      new KernelError(diagnostics),
      422,
      {
        code: "VALIDATION_ERROR",
        message: "分析单元未通过内核校验",
        diagnostics,
      },
    ],
  ] as const) {
    const transmitted = serializeBusinessError(error);
    assert.equal(transmitted.status, status);
    const received = normalizeAppError(new Error(transmitted.message));
    assert.deepEqual(parseAppErrorPayload(received), payload);
    assert.equal(received.status, status);
  }
  const kernel = normalizeAppError(serializeBusinessError(new KernelError(diagnostics)));
  assert.equal(getErrorMessage(kernel), "认证单元「missing」不存在");
});

test("input validation reaches the client with Chinese field errors and hides internal failures", () => {
  configureProtocolLocale();
  try {
    validate(z.object({ count: z.int().positive() }))({ count: 0 });
    assert.fail("expected invalid input");
  } catch (error) {
    const failure = normalizeAppError(serializeBusinessError(error));
    assert.equal(failure.code, "VALIDATION_ERROR");
    assert.equal(failure.status, 400);
    assert.ok(Array.isArray(failure.details));
    assert.equal(failure.details[0].field, "count");
    assert.match(failure.details[0].message, /[一-鿿]/);
  }
  const error = normalizeAppError(serializeBusinessError(new Error("private data")));
  assert.equal(error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(error.message, /private data/);
});

test("invalid board updates are rejected at the RPC boundary with status 400", () => {
  for (const input of [
    null,
    { id: "board" },
    { id: "board", patch: null },
    { id: "board", patch: { revision: 0 } },
    { id: "board", patch: { title: "Title", unknown: true } },
  ]) {
    const result = updateBoardRequest.safeParse(input);
    assert.ok(!result.success);
    assert.equal(serializeBusinessError(result.error).status, 400);
  }
});
