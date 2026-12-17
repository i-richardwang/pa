import { describe, expect, test } from "bun:test";
import { extractErrorMessage, extractToolError, runIdFrom } from "./result_delivery.ts";

const text = (value: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: value }],
});

describe("result_delivery", () => {
  test("工具错误读取内核 JSON message，否则保留原文，空内容回退到稳定提示", () => {
    expect(
      extractToolError(
        text(
          JSON.stringify({
            code: "NOT_FOUND",
            disposition: "stop_and_explain",
            message: "分析不存在、已过期或无权访问",
          }),
        ),
        "默认错误",
      ),
    ).toBe("分析不存在、已过期或无权访问");
    expect(extractToolError(text("权限不足"), "默认错误")).toBe("权限不足");
    expect(extractToolError(text("{not json"), "默认错误")).toBe("{not json");
    expect(extractToolError(text(JSON.stringify({ code: "X" })), "默认错误")).toBe('{"code":"X"}');
    expect(extractToolError({ isError: true, content: [] }, "默认错误")).toBe("默认错误");
  });

  test("异常消息优先，空消息回退", () => {
    expect(extractErrorMessage(new Error(" 超时 "), "默认")).toBe("超时");
    expect(extractErrorMessage("  ", "默认")).toBe("默认");
    expect(extractErrorMessage(null, "默认")).toBe("默认");
  });

  test("runIdFrom 读取并修剪 run_id", () => {
    expect(runIdFrom({ run_id: " run_9 " })).toBe("run_9");
    expect(runIdFrom({ run_id: "" })).toBeUndefined();
    expect(runIdFrom([])).toBeUndefined();
  });
});
