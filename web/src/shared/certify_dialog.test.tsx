// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import type { CertificationEvidence, MetricInspection } from "@pa/server/console-protocol";
import { agentHarness, cardOf, headcountRecipe } from "../../tests/agent_harness";
import { countOf } from "../../tests/definitions";
import { AppClientError } from "../lib/errors";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let CertifyDialog: typeof import("./CertifyDialog").CertifyDialog;

beforeAll(async () => {
  harness = await agentHarness();
  ({ CertifyDialog } = await import("./CertifyDialog"));
});
beforeEach(() => {
  jest.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  harness.reset();
  jest.useRealTimers();
});
afterAll(() => harness.close());

const personal = { id: "headcount_custom", version: "3", title: "上海在职人数" };
const params = [{ name: "level", type: "string", title: "职级", default: "P5" }] as const;
const reading = countOf("在职人数", "员工月末快照", "headcount");
const inspection = {
  metric: {
    ...personal,
    supports_group_by: true,
    params,
    output: "base",
    status: "derived",
    space: "personal",
  },
  reading,
  sql: { blocks: [{ text: "SELECT 1;" }] },
  recipe: { ...headcountRecipe, ...personal, primary_measure: "headcount" },
  sources: ["staff"],
  dimensions: [
    { key: "org", title: "组织", scalar: "string", groupable: true },
    { key: "city", title: "城市", scalar: "string", groupable: true },
  ],
  calls: [],
  downstream: [],
  official_views: [],
  boards: [],
} as unknown as MetricInspection;
const snapshot: CertificationEvidence = {
  basis: "snapshot",
  figure: {
    clock: { kind: "point", at: "2026-11" },
    group_by: [],
    params: { level: "P5" },
    column: "headcount",
    org_scope: { kind: "scoped", organizations: ["Org A", "Org B"] },
  },
  value: 2000,
};
interface PlanInput {
  id: string;
  version: string;
  title?: string;
  checks: unknown[];
  preview?: boolean;
}
const DIGEST = "d1";
const planned = (evidence: CertificationEvidence[] = [snapshot], digest = DIGEST) => ({
  ok: true,
  change: {
    evidence,
    digest,
    reading,
    head: {
      ...inspection.recipe,
      id: "headcount_custom_official",
      version: "1",
      status: "certified",
      space: "certified",
    },
    sql: { blocks: [{ text: "SELECT 2;" }] },
  },
});
const settle = () =>
  harness.rtl.act(async () => {
    jest.advanceTimersByTime(300);
  });
const plans = () => harness.called("planCertificationFn") as PlanInput[];
const refused = (node_id: string, message: string) => ({
  ok: false,
  diagnostics: [{ code: "LIFECYCLE_INVALID", node_id, message }],
});

async function openDialog(
  plan: (data: PlanInput) => unknown = () => planned(),
  metric = inspection,
) {
  Object.assign(harness.server.answers, {
    inspectMetricFn: () => metric,
    planCertificationFn: plan,
  });
  let open = true;
  const page = await harness.mount(
    <CertifyDialog
      card={cardOf("run_a", { trust_badge: "derived" })}
      overlay={{
        open,
        onOpenChange: (next) => {
          open = next;
        },
      }}
      personal={personal}
    />,
  );
  const { view, click } = page;
  const field = (label: string) => view.getByLabelText<HTMLInputElement>(label);
  const publish = () => view.getByRole("button", { name: "发布" }) as HTMLButtonElement;
  /** Takes one option of a select, whose popup is the one that is open. */
  const choose = async (select: Element, option: string) => {
    await click(select);
    const options = view.getAllByRole("option", { name: option });
    const target = options.find((item) => item.closest("[data-open]"))!;
    // A mouse has to press the option it clicks.
    harness.rtl.fireEvent.pointerDown(target);
    await click(target);
  };
  return { ...page, field, publish, choose, isOpen: () => open };
}

test("打开即写明将发布的定义和系统实际算出的留底数值，填好名称与标识即可发布", async () => {
  harness.server.answers.certifyMetricFn = () => ({ ok: true, title: personal.title });
  const { view, press, field, isOpen } = await openDialog();
  const text = view.getByRole("dialog").textContent!;
  expect(view.queryByRole("button", { name: "让 AI 起草" })).toBeNull();
  const order = ["将发布的定义", "可调参数", "发布设置", "留底数值", "外部核对（可选）"].map(
    (part) => text.indexOf(part),
  );
  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(document.querySelector("[data-evidence=snapshot]")?.textContent).toBe(
    "在职人数2,000回归快照2026年11月 · 分组维度 整体 · 职级 P5 · Org A、Org B",
  );
  expect(document.querySelector("[data-certify-check]")).toBeNull();

  const subject = { metric_id: "headcount_custom", version_to_certify: "3" };
  const preview = { id: "certification_preview", version: "1", preview: true, checks: [] };
  expect<object[]>(plans()).toEqual([{ ...subject, ...preview }]);
  await press(/^采用建议/);
  expect(field("业务标识").value).toBe("headcount_custom_official");
  // The name chosen, what will be published is worked out at once under that very name.
  const request = {
    ...subject,
    id: "headcount_custom_official",
    version: "1",
    title: "上海在职人数",
    checks: [],
  };
  expect<object[]>(plans().slice(1)).toEqual([request]);
  await press("发布");
  expect(harness.called("certifyMetricFn")).toEqual([{ ...request, expect_digest: DIGEST }]);
  expect(isOpen()).toBe(false);
});

test("发布的正是预览过的那一份：名称、说明改过就按新的内容重新核对，停下来才算一次", async () => {
  harness.server.answers.certifyMetricFn = () => ({ ok: true, title: "新名称" });
  const { press, type, field, publish, view } = await openDialog(({ title }) =>
    planned([snapshot], `digest of ${title}`),
  );
  await press(/^采用建议/);
  expect(publish().disabled).toBe(false);
  for (const title of ["新", "新名", "新名称"]) {
    await type(field("名称"), title);
    expect(publish().disabled).toBe(true);
    expect(view.getByText("正在按最新数据核对")).toBeTruthy();
  }
  expect(document.querySelector("[data-evidence=snapshot]")).toBeTruthy();
  await settle();
  expect(plans().map(({ title }) => title)).toEqual([undefined, "上海在职人数", "新名称"]);
  await press("发布");
  expect(harness.called("certifyMetricFn")).toMatchObject([
    { title: "新名称", expect_digest: "digest of 新名称" },
  ]);
});

test("确认之后数据变了：不会发布，重新算出留底数值，请管理员看过再发布", async () => {
  let latest = { value: 2000, digest: "before" };
  const { view, press, publish, isOpen } = await openDialog(() =>
    planned([{ ...snapshot, value: latest.value }], latest.digest),
  );
  const message = "状态已变化，请确认最新内容后再提交";
  harness.server.answers.certifyMetricFn = ({ expect_digest }: { expect_digest: string }) => {
    if (expect_digest === latest.digest) return { ok: true, title: personal.title };
    throw new AppClientError({ code: "CONFLICT", message });
  };
  const shown = () => document.querySelector("[data-evidence=snapshot]")?.textContent;
  await press(/^采用建议/);
  expect(shown()).toContain("2,000");
  latest = { value: 2012, digest: "after" };
  await press("发布");
  expect(isOpen()).toBe(true);
  const alert = view.getByRole("alert").textContent;
  expect(alert).toContain(message);
  expect(alert).toContain("已按最新状态重新计算，请确认下方的留底数值后再发布。");
  expect(shown()).toContain("2,012");
  expect(harness.called("certifyMetricFn")).toHaveLength(1);
  expect(publish().disabled).toBe(false);
  await press("发布");
  expect(harness.called("certifyMetricFn")).toMatchObject([
    { expect_digest: "before" },
    { expect_digest: "after" },
  ]);
  expect(isOpen()).toBe(false);
});

test("业务标识或版本已被占用时，发布之前就说明，换一个即可继续", async () => {
  const message = "单元「headcount_custom_official」的版本 1 已存在";
  const { view, press, type, field, publish } = await openDialog(({ id, preview }) => {
    if (!preview && id === "headcount_custom_official")
      throw new AppClientError({ code: "CONFLICT", message });
    return planned();
  });
  await press(/^采用建议/);
  expect(view.getByRole("alert").textContent).toBe(message);
  expect(field("业务标识").getAttribute("aria-invalid")).toBe("true");
  expect(document.querySelector("[data-evidence=snapshot]")).toBeTruthy();
  expect(publish().disabled).toBe(true);
  await type(field("业务标识"), "headcount_shanghai");
  await settle();
  expect(view.queryByRole("alert")).toBeNull();
  expect(publish().disabled).toBe(false);
});

test("外部核对只收自己填写的值，可以核对当前卡片的分组或自己写的分组；没有对上的标红，改过即恢复", async () => {
  const message = "第 2 项核对没有对上：期望 0.032，实际为 0.05";
  const { view, press, type, field, publish, choose } = await openDialog(({ checks }) =>
    checks.length > 1 && (checks[1] as { expect: number }).expect !== 0.05
      ? refused("checks.1", message)
      : planned(),
  );
  await press(/^采用建议/);
  await press("添加核对数值");
  expect(field("已核实的值").value).toBe("");
  expect(field("时点").value).toBe("2026-11");
  expect(field("职级").value).toBe("P5");
  expect(publish().disabled).toBe(true);
  expect(view.getByText("第 1 项核对：请填写已核实的值")).toBeTruthy();
  await choose(view.getByRole("combobox", { name: "核对对象" }), "Org A");
  await type(field("已核实的值"), "1,200");

  await press("添加核对数值");
  const second = harness.rtl.within(view.getByRole("listitem", { name: "第 2 项核对" }));
  const own = (label: string) => second.getByLabelText<HTMLInputElement>(label);
  await choose(second.getByRole("combobox", { name: "核对对象" }), "自己填写分组");
  await type(own("组织"), "Org B");
  await type(own("职级"), "P6");
  await type(own("已核实的值"), "0.032");
  await settle();
  expect(plans().slice(-1)).toMatchObject([
    {
      checks: [
        {
          clock: "2026-11",
          group_by: ["org"],
          params: { level: "P5" },
          row_where: { org: "Org A" },
          column: "headcount",
          expect: 1200,
          decimals: 0,
        },
        {
          group_by: ["org"],
          params: { level: "P6" },
          row_where: { org: "Org B" },
          expect: 0.032,
          decimals: 3,
        },
      ],
    },
  ]);
  // A figure that does not hold is told before anyone asks to publish on it.
  expect(view.getByText(message)).toBeTruthy();
  expect(publish().disabled).toBe(true);
  const invalid = () =>
    view.getAllByLabelText("已核实的值").map((input) => input.getAttribute("aria-invalid"));
  expect(invalid()).toEqual([null, "true"]);
  await type(own("已核实的值"), "0.05");
  expect(invalid()).toEqual([null, null]);
  await settle();
  expect(publish().disabled).toBe(false);
});

test("核对按来源单位录入，预览基本单位与精度，切换数值不沿用原来的数字", async () => {
  const { formula } = reading.measures[0]!;
  const { view, press, type, field, choose, click } = await openDialog(
    () =>
      planned([{ ...snapshot, figure: { ...snapshot.figure, column: "amount" }, value: 30001.25 }]),
    {
      ...inspection,
      recipe: { ...inspection.recipe, primary_measure: "amount" },
      reading: {
        ...reading,
        measures: [
          { key: "amount", title: "总额", value_unit: { symbol: "元", scale: "万" }, formula },
          {
            key: "average",
            title: "人均费用",
            quantity: "rate",
            value_unit: { symbol: "元/人月" },
            formula,
          },
          { key: "rate", title: "占比", value_unit: "percent", formula },
        ],
      },
    },
  );
  await press(/^采用建议/);
  expect(document.querySelector("[data-evidence=snapshot]")?.textContent).toContain(
    "总额（元）30,001.25",
  );
  await press("添加核对数值");
  const select = view.getByRole("combobox", { name: "数值" });
  expect(select.textContent).toContain("总额（万元）");
  const amount = field("已核实的值");
  expect(amount.value).toBe("");
  const source = view.getByRole("combobox", { name: "来源单位" });
  expect(source.textContent).toContain("万元");
  await type(amount, "3.20");
  expect(document.getElementById(amount.getAttribute("aria-describedby")!)?.textContent).toContain(
    "按 32,000 元 核对，精确到 100 元",
  );
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ column: "amount", expect: 32000, decimals: -2 }],
  });
  await choose(source, "亿元");
  await type(amount, "1.02");
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ column: "amount", expect: 102000000, decimals: -6 }],
  });
  await choose(source, "元");
  await type(amount, "30001");
  await click(view.getByRole("checkbox", { name: "来源已四舍五入到个位" }));
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ column: "amount", expect: 30001, decimals: "units" }],
  });
  await type(amount, "30001.250");
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ column: "amount", expect: 30001.25, decimals: 3 }],
  });
  await choose(select, "人均费用（元/人月）");
  expect(field("已核实的值").placeholder).not.toContain("%");
  expect(field("已核实的值").value).toBe("");
  expect(source.textContent).toContain("元/人月");
  await choose(select, "占比（%）");
  expect(view.queryByRole("combobox", { name: "来源单位" })).toBeNull();
  await type(field("已核实的值（%）"), "0.8");
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ column: "rate", expect: 0.008, decimals: 3 }],
  });
});

test("系统算不出留底数值时说明原因且不能发布，填写一项外部核对后按它重新计算", async () => {
  const message = "参数「职级」没有默认值，无法计算留底数值";
  const { view, press, type, field, publish } = await openDialog(({ checks }) =>
    checks.length ? planned() : refused("checks", message),
  );
  expect(view.getByText(message)).toBeTruthy();
  expect(view.queryByRole("button", { name: "重新计算" })).toBeNull();
  // Before the metric has a name, it is worked out from the check on request.
  await press("添加核对数值");
  await type(field("已核实的值"), "2000");
  await press("重新计算");
  const checks = [{ column: "headcount", expect: 2000, decimals: 0 }];
  expect(plans().at(-1)).toMatchObject({ preview: true, checks });
  expect(document.querySelector("[data-evidence=snapshot]")).toBeTruthy();
  expect(publish().disabled).toBe(true);

  await press(/^采用建议/);
  expect(plans().at(-1)).toMatchObject({ id: "headcount_custom_official", checks });
  expect(publish().disabled).toBe(false);
  // The figure on show was computed for the check as it was then.
  await type(field("已核实的值"), "2001");
  expect(publish().disabled).toBe(true);
  await settle();
  expect(plans().at(-1)).toMatchObject({ checks: [{ expect: 2001 }] });
  expect(publish().disabled).toBe(false);
  await press("移除第 1 项核对");
  expect(publish().disabled).toBe(true);
  await settle();
  expect(view.getAllByText(message).length).toBeGreaterThan(0);
  expect(publish().disabled).toBe(true);
});

test("最新结果没有可以显示的数值时如实说明，只以外部核对发布", async () => {
  const attested: CertificationEvidence = {
    basis: "attested",
    figure: snapshot.figure,
    expect: 2000,
    decimals: 0,
  };
  const { view, press, type, field, publish } = await openDialog(({ checks }) =>
    checks.length ? planned([attested]) : refused("checks", "最新结果为空或受最小样本量保护"),
  );
  await press(/^采用建议/);
  expect(publish().disabled).toBe(true);
  await press("添加核对数值");
  await type(field("已核实的值"), "2000");
  await settle();
  expect(view.getByText(/这次只以外部核对为准/)).toBeTruthy();
  expect(document.querySelector("[data-evidence]")).toBeNull();
  expect(publish().disabled).toBe(false);
});

test("逐月核对保留月份，提交时也按月份计算", async () => {
  const { view, press, type, field } = await openDialog(() => planned(), {
    ...inspection,
    fixed_dimensions: [{ key: "month", title: "计划月份", scalar: "date" }],
  });
  await press(/^采用建议/);
  await press("添加核对数值");
  expect(view.queryByLabelText("不按计划月份分组")).toBeNull();
  await type(field("计划月份"), "2026-11-01");
  await type(field("已核实的值"), "2000");
  await settle();
  expect(plans().at(-1)).toMatchObject({
    checks: [{ group_by: ["month"], row_where: { month: "2026-11-01" } }],
  });
});

test("固定分组或含固有轴的指标不提供整体选项，也不能删除固定轴或向固定分组的指标追加无效维度", async () => {
  const fixedMetric = {
    ...inspection,
    metric: { ...inspection.metric, supports_group_by: false, params },
    fixed_dimensions: [{ key: "org", title: "组织", scalar: "string" }],
  } as unknown as MetricInspection;
  const { view, press, choose } = await openDialog(
    () =>
      planned([
        {
          ...snapshot,
          figure: { ...snapshot.figure, params: { level: "P5" }, row_where: { org: "Org A" } },
        },
      ]),
    fixedMetric,
  );
  await press("添加核对数值");
  expect(view.queryByLabelText("不按组织分组")).toBeNull();
  expect(view.queryByRole("button", { name: "再加一个分组" })).toBeNull();
  await choose(view.getByRole("combobox", { name: "核对对象" }), "自己填写分组");
  expect(view.queryByRole("option", { name: "整体" })).toBeNull();
  expect(view.getByLabelText("组织")).toBeTruthy();
  expect(view.queryByLabelText("不按组织分组")).toBeNull();
});

test("将发布的定义随正式计划同时切换说明、SQL 和 YAML", async () => {
  const { press, view } = await openDialog(() => {
    const plan = planned();
    return {
      ...plan,
      change: { ...plan.change, reading: countOf("正式人数", "正式员工快照", "headcount") },
    };
  });
  await press("完整定义");
  const code = () => view.getByRole("dialog").querySelector("pre")?.textContent;
  expect(code()).toBe("SELECT 1;");
  await press(/^采用建议/);
  expect(view.getByRole("dialog").textContent).toContain("正式员工快照");
  expect(code()).toBe("SELECT 2;");
  await press("YAML");
  expect(code()).toContain("id: headcount_custom_official");
  expect(code()).toContain('version: "1"');
  expect(code()).toContain("status: certified");
  await press("SQL");
});
