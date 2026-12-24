import { describe, expect, test } from "bun:test";
import {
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
  recipe: { steps: [{ op: "call" }, { op: "call" }] },
  calls: [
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

  const reading = (...read: string[]) => ({
    steps: read.map((source) => ({ op: "scan", source })),
  });

  test("只经引用读到的数据源不与根指标直连，根指标按有无引用落在第 2 或第 3 列", () => {
    expect(has("source:leaves", "metric:leavers")).toBe(true);
    expect(has("source:staff", "metric:turnover_rate")).toBe(false);
    expect(graph.nodes.find((n) => n.key === graph.root)?.column).toBe(2);
    const basic = metricLineage({ ...inspection, calls: [], recipe: reading("staff") }, sources);
    expect(basic.nodes.find((n) => n.key === basic.root)?.column).toBe(1);
    expect(basic.edges).toContainEqual(["source:staff", "metric:turnover_rate"]);
    expect(
      metricLineage({ ...inspection, recipe: reading("hidden"), calls: [] }, sources).nodes,
    ).not.toContainEqual(expect.objectContaining({ column: 0 }));
  });

  test("自己读取的数据源即使所引用的指标也读取，仍保留直连边", () => {
    const { root, nodes, edges } = metricLineage(
      { ...inspection, recipe: reading("staff", "staff") },
      sources,
    );
    expect(edges.filter(([from]) => from === "source:staff")).toEqual([
      ["source:staff", root],
      ["source:staff", "metric:avg_headcount"],
    ]);
    expect(edges).not.toContainEqual(["source:leaves", root]);
    expect(nodes.filter(({ key }) => key === "source:staff")).toHaveLength(1);
  });

  test("引用复合指标的指标经它连到数据源，不直连也不留孤立节点", () => {
    const { root, nodes, edges } = metricLineage(
      {
        metric: { id: "custom", title: "离职率（自定义）" },
        recipe: { steps: [{ op: "call" }] },
        calls: [{ unit_id: "turnover_rate", title: "离职率", sources: ["leaves", "staff"] }],
        downstream: [],
        official_views: [],
        boards: [],
      },
      sources,
    );
    expect(root).toBe("metric:custom");
    expect(edges).toEqual([
      ["source:leaves", "metric:turnover_rate"],
      ["source:staff", "metric:turnover_rate"],
      ["metric:turnover_rate", "metric:custom"],
    ]);
    const linked = new Set(edges.flat());
    expect(nodes.every((n) => linked.has(n.key))).toBe(true);
  });

  test("同一指标的两个版本是两个节点，点开时带着自己的版本", () => {
    const called = { unit_id: "leavers", title: "离职人数", sources: ["leaves"] };
    const { nodes, edges } = metricLineage(
      {
        ...inspection,
        metric: { id: "turnover_rate", version: "2", title: "离职率" },
        calls: [
          { ...called, version: "1" },
          { ...called, version: "2" },
        ],
        downstream: [{ id: "turnover_rate", version: "3", title: "离职率" }],
      },
      sources,
    );
    const metrics = nodes.flatMap(({ key, target }) => (target.kind === "metric" ? [key] : []));
    expect(metrics.toSorted()).toEqual([
      "metric:leavers@1",
      "metric:leavers@2",
      "metric:turnover_rate@2",
      "metric:turnover_rate@3",
    ]);
    expect(nodes.find(({ key }) => key === "metric:leavers@2")?.target).toEqual({
      kind: "metric",
      id: "leavers",
      version: "2",
    });
    expect(edges).toContainEqual(["metric:leavers@1", "metric:turnover_rate@2"]);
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
        expect(a.x !== b.x || Math.abs(a.y - b.y) >= a.height).toBe(true);
  });

  test("各列顶端对齐，当前指标不会被很长的一列推到下方", () => {
    const views = Array.from({ length: 12 }, (_, i) => node(`v${i}`, 3));
    const nodes = [node("s", 0), node("root", 1), ...views];
    const edges: LineageEdge[] = [
      ["s", "root"],
      ...views.map((view): LineageEdge => ["root", view.key]),
    ];
    const { position } = layoutLineage(nodes, edges);
    const tops = Map.groupBy(position.values(), ({ x }) => x);
    const heads = [...tops.values()].map((column) => Math.min(...column.map(({ y }) => y)));
    expect(heads).toHaveLength(3);
    expect(new Set(heads).size).toBe(1);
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
  });

  test("没有节点的列不占位，隔着空列的两列按相邻列连线，列宽随最长的标题", () => {
    const nodes = [node("s", 0), node("m", 1), node("入职队列十二个月留存率", 1), node("b", 4)];
    const layout = layoutLineage(nodes, [
      ["s", "m"],
      ["m", "b"],
    ]);
    expect(layout.columns.map((column) => column.label)).toEqual(["数据源", "基础指标", "看板"]);
    const boxes = ["s", "m", "b"].map((key) => layout.position.get(key)!);
    expect(layout.columns.map((column) => column.x)).toEqual(boxes.map((box) => box.x));
    const [first, second, third] = boxes;
    expect(second!.width).toBeGreaterThan(first!.width);
    expect(third!.x - second!.x - second!.width).toBe(second!.x - first!.x - first!.width);
    expect(layout.width).toBe(third!.x + third!.width);
    expect(layout.paths.every((path) => path.d.includes(" C"))).toBe(true);
  });

  test("同列的边在列右侧的通道内折返，离开该列的边直穿通道后才转弯", () => {
    const nodes = [node("s", 0), node("r", 2), node("d1", 2), node("d2", 2), node("v", 3)];
    const edges: LineageEdge[] = [
      ["s", "r"],
      ["r", "d1"],
      ["r", "d2"],
      ["r", "v"],
      ["r", "b"],
    ];
    const layout = layoutLineage([...nodes, node("b", 4)], edges);
    const xs = (from: string, to: string) =>
      layout.paths
        .find((path) => path.from === from && path.to === to)!
        .d.split(/(?=[A-Z])/)
        .flatMap((step) =>
          step[0] === "V"
            ? []
            : step
                .slice(1)
                .split(",")
                .map((point) => Number(point.trim().split(" ")[0])),
        );
    const root = layout.position.get("r")!;
    const right = root.x + root.width;
    const channel = Math.max(...xs("r", "d1"), ...xs("r", "d2"));
    expect(channel).toBeGreaterThan(right);
    for (const to of ["v", "b"]) {
      const [start, straight, ...bends] = xs("r", to);
      expect(start).toBe(right);
      expect(straight).toBeGreaterThan(channel);
      for (const x of bends) expect(x).toBeGreaterThan(channel);
    }
  });

  test("孤立节点保持原有次序", () => {
    const layout = layoutLineage([node("r", 2), node("d", 2), node("lonely", 2)], [["r", "d"]]);
    const ys = ["r", "d", "lonely"].map((key) => layout.position.get(key)!.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });
});
