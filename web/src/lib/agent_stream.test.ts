import { describe, expect, test } from "bun:test";
import { parseSseFrames } from "./agent_stream";

describe("parseSseFrames", () => {
  test("解析完整帧并保留未结束的尾部", () => {
    const { events, rest } = parseSseFrames(
      'event: session\ndata: {"session_id":"s1","title":"在职人数"}\n\n' +
        'event: text_delta\ndata: {"delta":"你好"}\n\n' +
        "event: done\ndata: {",
    );
    expect(events).toEqual([
      { type: "session", session_id: "s1", title: "在职人数" },
      { type: "text_delta", delta: "你好" },
    ]);
    expect(rest).toBe("event: done\ndata: {");
  });

  test("忽略未知事件与损坏的 JSON，并兼容 CRLF", () => {
    const { events } = parseSseFrames(
      'event: ping\ndata: {}\r\n\r\nevent: card\ndata: not-json\r\n\r\nevent: done\r\ndata: {"run_ids":["r1"]}\r\n\r\n',
    );
    expect(events).toEqual([{ type: "done", run_ids: ["r1"] }]);
  });
});
