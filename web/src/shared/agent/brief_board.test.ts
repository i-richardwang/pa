import { expect, test } from "bun:test";
import { answered, asked, attributionOf, cardOf } from "../../../tests/agent_harness";
import { briefSections, completeAnswers } from "./brief_board";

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
      [{ kind: "card", turn_id: 2, run_id: "run_plain" }, null, { kind: "prose", turn_id: 2 }],
    ],
    ["再看一次", [{ kind: "prose", turn_id: 4 }]],
  ]);
});

test("只收起同一轮完整选中的回答，原卡不能替代另一轮的同名卡或明细", () => {
  const turns = [
    answered(2, [cardOf("a"), cardOf("b")], { content: "结论" }),
    answered(4, [cardOf("a")], { content: "" }),
    answered(6, [], { content: "仅正文" }),
    answered(8, [cardOf("c")], { content: "" }),
  ];
  turns[3]!.cards![0]!.records = [{ row: 0, measure: "x", kind: "records" }];
  const partial = [
    { kind: "prose", turn_id: 2 },
    { kind: "card", turn_id: 2, run_id: "a" },
    { kind: "prose", turn_id: 6 },
    { kind: "card", turn_id: 8, run_id: "c" },
  ] as const;
  expect([...completeAnswers(turns, [...partial])]).toEqual([6]);
  expect([
    ...completeAnswers(turns, [...partial, { kind: "card", turn_id: 2, run_id: "b" }]),
  ]).toEqual([2, 6]);
});
