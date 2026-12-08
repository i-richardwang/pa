import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LimitExceededError,
  PrivateReportsConflictError,
  UnauthorizedError,
  ValidationError,
} from "@pa/server/errors";
import { z } from "zod";
import {
  normalizeAppError,
  parseAppErrorPayload,
  getPrivateReportsConflict,
} from "../lib/errors.ts";
import { serializeBusinessError } from "./errors.ts";
import { validate } from "./inputs.ts";

test("serialized server errors retain business codes, limit details and field diagnostics", () => {
  const diagnostics = [
    { code: "missing", field: "metric", message: "缺少指标", suggestion: "选择指标" },
  ];
  for (const [error, payload] of [
    [
      new UnauthorizedError(),
      { code: "UNAUTHORIZED", message: "未登录或凭证已失效，请重新登录后重试" },
    ],
    [
      new LimitExceededError(5, 8),
      {
        code: "LIMIT_EXCEEDED",
        message:
          "查询结果共 8 行，超出上限（5 行），请增加筛选、减少分组维度，或设置 sort.limit.count",
        details: { limit: 5, actual: 8 },
      },
    ],
    [
      new ValidationError("无效查询", diagnostics),
      { code: "VALIDATION_ERROR", message: "无效查询", diagnostics },
    ],
  ] as const) {
    const transmitted = serializeBusinessError(error);
    assert.deepEqual(parseAppErrorPayload(JSON.parse(transmitted.message)), payload);
    assert.deepEqual(parseAppErrorPayload(normalizeAppError(transmitted)), payload);
  }
});

test("shared-board conflicts preserve the report list and status after serialization", () => {
  const reports = [
    { id: "private-report", name: "私有报告", revision: 3 },
    { id: "another-report", name: "另一个私有报告", revision: 1 },
  ];
  const serialized = serializeBusinessError(new PrivateReportsConflictError(reports));
  const received = new Error(serialized.message);

  assert.equal(normalizeAppError(received).code, "private_reports_on_shared_board");
  assert.equal(normalizeAppError(received).status, 409);
  assert.deepEqual(getPrivateReportsConflict(received), reports);
  assert.equal(getPrivateReportsConflict(new Error("其他冲突")), null);
  assert.equal(
    getPrivateReportsConflict({
      code: "private_reports_on_shared_board",
      message: "共享看板包含私有报告",
      details: { reports: [...reports, { id: "invalid", name: "缺少修订号" }] },
    }),
    null,
  );
});

test("input validation reaches the client with field errors and hides internal failures", () => {
  try {
    validate(z.object({ count: z.int().positive() }))({ count: 0 });
    assert.fail("expected invalid input");
  } catch (error) {
    const failure = normalizeAppError(serializeBusinessError(error));
    assert.equal(failure.code, "VALIDATION_ERROR");
    assert.equal(failure.status, 400);
    assert.ok(Array.isArray(failure.details));
    assert.equal(failure.details[0].field, "count");
    assert.match(failure.details[0].message, /[\u4e00-\u9fff]/);
  }
  const error = normalizeAppError(serializeBusinessError(new Error("private data")));
  assert.equal(error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(error.message, /private data/);
});
