import assert from "node:assert/strict";
import { test } from "node:test";
import { LimitExceededError, UnauthorizedError, ValidationError } from "@pa/server/errors";
import { z } from "zod";
import { normalizeAppError, parseAppErrorPayload } from "../lib/errors.ts";
import { serializeBusinessError } from "./errors.ts";
import { validate } from "./inputs.ts";

test("serialized server errors retain business codes, limit details and field diagnostics", () => {
  const diagnostics = [
    { code: "missing", field: "metric", message: "缺少指标", suggestion: "选择指标" },
  ];
  for (const [error, payload] of [
    [new UnauthorizedError(), { code: "UNAUTHORIZED", message: "Authentication required" }],
    [
      new LimitExceededError(5, 8),
      {
        code: "LIMIT_EXCEEDED",
        message: "Result contains 8 rows (limit 5)",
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
  }
  const error = normalizeAppError(serializeBusinessError(new Error("private data")));
  assert.equal(error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(error.message, /private data/);
});
