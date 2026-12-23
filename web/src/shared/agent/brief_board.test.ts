import { describe, expect, test } from "bun:test";
import type { AgentTurnView, BriefBlock } from "@pa/server/console-protocol";
import {
  answered,
  asked,
  attributionOf,
  cardOf,
  comparedCardOf,
} from "../../../tests/agent_harness";
import { briefSections, briefTiles, pieceView } from "./brief_board";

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

  test("叙述去掉多余空白，并记下它引用的卡片所在的数据版本", () => {
    const [first, second] = briefSections(turns).map((s) => s.pieces[0]);
    expect(first).toMatchObject({ markdown: "第一段。\n\n第二段。", publication: "v0" });
    expect(second).toMatchObject({ markdown: "同一张卡片。", publication: "v1" });
  });

  test("动态看板的视图随数据更新，汇报报告的视图锁定；都不带对比", () => {
    const live = pieceView(unnamed, { preset: "dashboard", visibility: "shared" });
    expect(live).toMatchObject({
      run_id: "run_unnamed",
      title: "临时口径",
      visibility: "shared",
      vintage_mode: "latest",
    });
    expect(pieceView(plain, { preset: "report", visibility: "private" })).toMatchObject({
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
  });

  test("瓦片按阅读顺序排布且互不重叠：叙述整行，对比卡片成为静态摘要", () => {
    const pieces = briefSections(turns).flatMap((s) => s.pieces);
    const tiles = briefTiles(pieces, (key) => `view-${key}`, "v9");
    expect(tiles.map((t) => t.kind)).toEqual([
      "markdown",
      "artifact",
      "artifact",
      "markdown",
      "markdown",
    ]);
    expect(tiles[1]).toMatchObject({ artifact_id: "view-2:1" });
    expect(tiles[3]).toMatchObject({ authored_publication_version: "v1" });
    expect((tiles[3] as { markdown_text: string }).markdown_text).toContain("对比 2026年10月");
    expect(tiles[0]!.layout).toMatchObject({ x: 0, y: 0, w: 12 });
    const cells = tiles.flatMap(({ layout: { x, y, w, h } }) =>
      Array.from({ length: w * h }, (_, i) => `${x + (i % w)},${y + Math.floor(i / w)}`),
    );
    expect(new Set(cells).size).toBe(cells.length);
    expect(tiles.every(({ layout: { x, w } }) => x + w <= 12)).toBe(true);
  });

  test("归因不是视图：在看板上成为静态摘要，记下它的数据版本", () => {
    const pieces = briefSections([
      asked(1, "为什么涨"),
      answered(2, [plain, attributionOf("attr_a", "run_plain")]),
    ]).flatMap((s) => s.pieces);
    expect(pieces.map((p) => p.kind)).toEqual(["card", "attribution"]);
    expect(briefTiles(pieces, () => "view", "v9")[1]).toMatchObject({
      kind: "markdown",
      markdown_text: expect.stringContaining("Org A +20"),
      authored_publication_version: "v1",
    });
  });

  test("没有卡片可依据的叙述记为建板时的数据版本", () => {
    const [section] = briefSections([
      asked(1, "你好"),
      answered(2, [], { brief: [prose("您好")] }),
    ]);
    expect(briefTiles(section!.pieces, () => "", "v9")[0]).toMatchObject({
      authored_publication_version: "v9",
    });
    expect(briefTiles(section!.pieces, () => "", undefined)[0]).not.toHaveProperty(
      "authored_publication_version",
    );
  });
});
