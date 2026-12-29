import { afterEach, expect, test } from "bun:test";
import { contextualTitle, type CrystalBoxPayload, resultContext } from "@pa/kernel/protocol";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import { asTable, pointCard, trend } from "./_card.ts";
import { cleanup, render } from "./_dom.ts";

afterEach(cleanup);

const filter = { column: "employment_type", op: "eq", value: "正式员工" } as const;
const scoped: CrystalBoxPayload = {
  ...pointCard,
  clock: { kind: "latest" },
  department_labels: { d2: "平台组" },
  view_spec: {
    ...pointCard.view_spec,
    org_scope: [
      { kind: "scoped", organizations: ["Org A", "Org B"] },
      { kind: "scoped", department_ids: ["d2"] },
    ],
    sort: [{ column: "headcount", direction: "desc" }],
    limit: 1,
  },
  run_facts: {
    ...pointCard.run_facts,
    view_filters: [{ filter, title: "用工类型" }],
    gates: [{ kind: "viewer_scope", clauses: [{ orgs: ["授权组"], dept_ids: [] }] }],
  },
};

test("计算范围只含视图选择和实参，将行数限制、观察时间与账号授权分开", () => {
  const context = resultContext(scoped);
  expect(context.clock).toBe("最新 2026年11月");
  expect(context.scope).toEqual([
    "组织范围：Org A、Org B ∩ 平台组",
    "用工类型：正式员工",
    "职级：P5",
  ]);
  expect(
    resultContext({
      ...scoped,
      rows: scoped.rows.slice(0, 1),
      view_spec: { ...scoped.view_spec, limit: 5 },
    }).order,
  ).toBe("在职人数降序 · 最多取前 5 项");
  expect(context.order).toBe("在职人数降序 · 前 1 项");
  expect(resultContext(scoped, { measure: "leave_rate" }).scope).toEqual(context.scope);
  expect(resultContext(scoped, { measure: "unknown" }).arguments).toEqual([]);
});

test("独立读表只为指标补足语境，已有的时点列或列名限定不重复", () => {
  const [group, count] = pointCard.columns;
  expect(contextualTitle(scoped, group!)).toBe("组织");
  expect(contextualTitle(scoped, count!)).toBe(
    "在职人数（最新 2026年11月 · 组织范围：Org A、Org B ∩ 平台组 · 用工类型：正式员工 · 职级 P5 · 在职人数降序 · 前 1 项）",
  );
  expect(contextualTitle(trend, count!, { includeClock: true })).toBe("在职人数（职级 P5）");
  const named = { ...count!, title: "在职人数（职级 P5）" };
  expect(contextualTitle(trend, named, { includeClock: true })).toBe(named.title);
});

test("整列为空时只保留表内的空值标记", () => {
  const card: CrystalBoxPayload = {
    ...scoped,
    rows: [{ ...scoped.rows[0]!, headcount: { value: null }, leave_rate: { value: null } }],
  };
  const { container } = render(<CrystalBoxCard payload={asTable(card)} />);
  expect(container.querySelector("tbody")?.textContent?.match(/—/g)).toHaveLength(2);
  expect(container.textContent).not.toContain("一列为空");
});
