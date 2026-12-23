import { expect, test } from "bun:test";
import { answered, asked, attributionOf, cardOf } from "../../../tests/agent_harness";
import { briefSections } from "./brief_board";

test("按提问分组，先卡片后文字；重复的卡片、空白文字与未完成的轮次不参与", () => {
  const plain = cardOf("run_plain");
  const sections = briefSections([
    asked(1, "人数如何"),
    answered(2, [plain, attributionOf("attr_a", "run_plain")], { content: "第一段。" }),
    asked(3, "再看一次"),
    answered(4, [plain], { content: "同一张卡片。" }),
    asked(5, "没有新内容"),
    answered(6, [plain], { content: "  " }),
    asked(7, "没写完"),
    answered(8, [cardOf("run_half")], { status: "cancelled", content: "一半" }),
  ]);
  expect(sections.map((s) => [s.question, s.pieces.map((p) => p.item)])).toEqual([
    [
      "人数如何",
      [
        { kind: "card", turn_id: 2, run_id: "run_plain" },
        { kind: "card", turn_id: 2, run_id: "attr_a" },
        { kind: "prose", turn_id: 2 },
      ],
    ],
    ["再看一次", [{ kind: "prose", turn_id: 4 }]],
  ]);
});
