import { describe, expect, test } from "bun:test";
import type { AgentTurnView, BriefBlock } from "@pa/server/console-protocol";
import {
  answered,
  asked,
  attributionOf,
  cardOf,
  comparedCardOf,
} from "../../../tests/agent_harness";
import { briefSections } from "./brief_board";

const prose = (markdown: string, ...cites: string[]): BriefBlock => ({
  kind: "prose",
  markdown,
  citations: cites.map((evidence_id) => ({ evidence_id, offset: 0 })),
  numbers: [],
});
const exhibit = (evidence_id: string) => ({ kind: "exhibit", evidence_id }) as const;

const plain = cardOf("run_plain");
const unnamed = cardOf("run_unnamed", {
  title: "临时口径",
  view_spec: { ...plain.view_spec, metrics: [{ unit_id: "metric_0a1b2c3d" }] },
  trust_badge: "derived",
  publication_version: "v0",
});
const compared = comparedCardOf("run_compared");
const turns: AgentTurnView[] = [
  asked(1, "人数如何"),
  answered(2, [plain, unnamed, compared], {
    brief: [
      prose("  \n第一段。  \n\n\n\n第二段。\n", "E2"),
      exhibit("E1"),
      exhibit("E2"),
      exhibit("E3"),
      prose("   "),
      { kind: "clarification", question: "看哪个组织？", options: [] },
    ],
  }),
  asked(3, "再看一次"),
  answered(4, [plain], { brief: [prose("同一张卡片。"), exhibit("E1"), exhibit("E7")] }),
  asked(5, "被隐藏"),
  answered(6, [cardOf("run_secret")], { redacted: true }),
  asked(7, "没写完"),
  answered(8, [cardOf("run_half")], { status: "cancelled" }),
];

describe("简报中可放上看板的内容", () => {
  test("按提问分组，区分叙述、普通卡片、对比卡片与不可用证据；隐藏与未完成的轮次不参与", () => {
    const sections = briefSections(turns);
    expect(sections.map((s) => [s.question, s.pieces.map((p) => p.kind)])).toEqual([
      ["人数如何", ["prose", "card", "card", "comparison"]],
      ["再看一次", ["prose", "unavailable"]],
    ]);
    expect(JSON.stringify(sections)).not.toContain("run_secret");
  });

  test("每项只记下它在对话中的位置，内容由服务端读取；不可用的卡片没有位置可选", () => {
    const items = briefSections(turns).flatMap((s) =>
      s.pieces.map((p) => (p.kind === "unavailable" ? p.reason : p.item)),
    );
    expect(items).toEqual([
      { kind: "prose", turn_id: 2, block_index: 0 },
      { kind: "exhibit", turn_id: 2, evidence_id: "E1" },
      { kind: "exhibit", turn_id: 2, evidence_id: "E2" },
      { kind: "exhibit", turn_id: 2, evidence_id: "E3" },
      { kind: "prose", turn_id: 4, block_index: 0 },
      "卡片当前不可查看",
    ]);
  });

  test("归因不是视图，单独标出", () => {
    const [section] = briefSections([
      asked(1, "为什么涨"),
      answered(2, [plain, attributionOf("attr_a", "run_plain")]),
    ]);
    expect(section!.pieces.map((p) => p.kind)).toEqual(["card", "attribution"]);
  });
});
