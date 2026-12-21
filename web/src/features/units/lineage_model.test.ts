import { describe, expect, test } from "bun:test";
import {
  LINEAGE_BOX,
  type LineageEdge,
  type LineageNode,
  layoutLineage,
  lineageOf,
  metricLineage,
} from "./lineage_model";

const sources = [
  { id: "staff", title: "人员月快照" },
  { id: "leaves", title: "离职事件" },
];
const inspection = {
  metric: { id: "turnover_rate", title: "离职率" },
  sources: ["staff", "leaves"],
  upstream: [
    { unit_id: "leavers", title: "离职人数", sources: ["leaves"] },
    { unit_id: "avg_headcount", title: "平均在职", sources: ["staff"] },
  ],
  downstream: [{ id: "turnover_rate_custom", title: "离职率（剔除试用期）" }],
  official_views: [
    { id: "org_health", title: "组织健康度" },
    { id: "flow", title: "人员流动" },
  ],
  boards: [
    { id: "b1", title: "经营看板", official_views: ["org_health"] },
    { id: "b2", title: "自建看板", official_views: [] },
    { id: "b3", title: "混合看板", official_views: ["org_health", "retired_view"] },
  ],
};

const node = (key: string, column: number): LineageNode => ({
  key,
  title: key,
  column,
  target: { kind: "metric", id: key },
});

describe("metricLineage", () => {
  const graph = metricLineage(inspection, sources);
  const has = (from: string, to: string) =>
    graph.edges.some((edge) => edge[0] === from && edge[1] === to);

  test("看板经由把指标带上板的官方视图相连，无官方视图时才直连指标", () => {
    expect(has("view:org_health", "board:b1")).toBe(true);
    expect(has("metric:turnover_rate", "board:b1")).toBe(false);
    expect(has("metric:turnover_rate", "board:b2")).toBe(true);
    expect(has("view:org_health", "board:b3")).toBe(true);
    expect(graph.nodes.some((n) => n.key === "view:retired_view")).toBe(false);
  });

  test("上游指标已读取的数据源不再与根指标重复直连，根指标按有无上游落在第 2 或第 3 列", () => {
    expect(has("source:leaves", "metric:leavers")).toBe(true);
    expect(has("source:staff", "metric:turnover_rate")).toBe(false);
    expect(graph.nodes.find((n) => n.key === graph.root)?.column).toBe(2);
    const basic = metricLineage({ ...inspection, upstream: [], sources: ["staff"] }, sources);
    expect(basic.nodes.find((n) => n.key === basic.root)?.column).toBe(1);
    expect(basic.edges).toContainEqual(["source:staff", "metric:turnover_rate"]);
    expect(
      metricLineage({ ...inspection, sources: ["hidden"], upstream: [] }, sources).nodes,
    ).not.toContainEqual(expect.objectContaining({ column: 0 }));
  });

  test("lineageOf 沿边向上下游传递且不串到旁支", () => {
    const reached = lineageOf("view:org_health", graph.edges);
    expect(reached.has("board:b1")).toBe(true);
    expect(reached.has("source:leaves")).toBe(true);
    expect(reached.has("board:b2")).toBe(false);
    expect(reached.has("view:flow")).toBe(false);
  });
});

describe("layoutLineage", () => {
  test("列内按邻居重心排序以消除交叉，节点互不重叠", () => {
    const nodes = [node("a", 0), node("b", 0), node("x", 1), node("y", 1)];
    const edges: LineageEdge[] = [
      ["a", "y"],
      ["b", "x"],
    ];
    const { position } = layoutLineage(nodes, edges);
    const above = (first: string, second: string) =>
      position.get(first)!.y < position.get(second)!.y;
    expect(above("a", "b")).toBe(above("y", "x"));
    const boxes = [...position.values()];
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(a.x !== b.x || Math.abs(a.y - b.y) >= LINEAGE_BOX.height).toBe(true);
  });

  test("跨列的边按列对各走一条走廊，且整段位于节点上方", () => {
    const nodes = [node("s", 0), node("m", 1), node("r", 2), node("v", 3), node("b", 4)];
    const edges: LineageEdge[] = [
      ["s", "m"],
      ["s", "r"],
      ["m", "r"],
      ["r", "b"],
      ["v", "b"],
      ["m", "v"],
    ];
    const layout = layoutLineage(nodes, edges);
    const lane = (from: string, to: string) => {
      const d = layout.paths.find((path) => path.from === from && path.to === to)!.d;
      return Number(/H[\d.]+ Q[\d.]+ ([\d.]+),/.exec(d.split(" V")[1]!)?.[1]);
    };
    const nodeTop = Math.min(...[...layout.position.values()].map((at) => at.y));
    const lanes = [lane("s", "r"), lane("r", "b"), lane("m", "v")];
    expect(new Set(lanes).size).toBe(3);
    for (const y of lanes) expect(y).toBeLessThan(nodeTop);
    expect(layout.paths).toHaveLength(edges.length);
    expect(layout.paths.every((path) => !path.d.includes("NaN"))).toBe(true);
    expect(layout.columns).toHaveLength(5);
  });

  test("同列的派生指标从右侧绕回，孤立节点保持原有次序", () => {
    const nodes = [node("r", 2), node("d", 2), node("lonely", 2)];
    const layout = layoutLineage(nodes, [["r", "d"]]);
    expect(layout.paths[0]?.d.startsWith(`M${LINEAGE_BOX.width + 400} `)).toBe(true);
    const ys = ["r", "d", "lonely"].map((key) => layout.position.get(key)!.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });
});
