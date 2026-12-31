// @vitest-environment happy-dom
import { expect, spyOn, test } from "bun:test";
import { createRef, StrictMode } from "react";
import { act, cleanup, fireEvent, render } from "./_dom.ts";
import {
  type CardHierarchy,
  type CrystalBoxPayload,
  type DimensionValues,
  type KernelOrgDirectoryView,
  MAX_DIMENSION_CANDIDATES,
  type RankingConflict,
  type Scalar,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { type CardHost, type CardVisit, cardVisit, type ViewEditPatch } from "../src/card_host.ts";
import { CardMenu } from "../src/components/CardMenu.tsx";
import { queryControls } from "../src/components/CardControls.tsx";
import { CardToolbar } from "../src/components/CardToolbar.tsx";
import { QueryActionRef } from "../src/components/control_kit.tsx";
import { ReadingCard } from "../src/components/ReadingCard.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import { ORG_HISTORY_ATTRIBUTION_NOTE } from "../src/org_directory_model.ts";
import type { DrillHistoryEntry } from "../src/view_edit.ts";
import {
  asTable,
  base,
  button,
  calledWith,
  click,
  deferred,
  dimensions,
  exact,
  labelled,
  openMenu,
  openPill,
  orgDirectory,
  pill,
  pointCard,
  popup,
  popupOpen,
  recorder,
  regroupable,
  trend,
  type,
} from "./_card.ts";

const withView = (
  payload: CrystalBoxPayload,
  view: Partial<CrystalBoxPayload["view_spec"]>,
): CrystalBoxPayload => ({ ...payload, view_spec: { ...payload.view_spec, ...view } });

const submit = (scope: ParentNode) =>
  act(async () => {
    fireEvent.submit(scope.querySelector("form")!);
  });

test("子面板退场时即使选项已被移除，仍保留当时的编辑内容", async () => {
  const menu = (busy: boolean) => (
    <CardMenu
      label="更多"
      trigger="更多"
      className=""
      disabled={busy}
      entries={
        busy ? [] : [{ key: "group", label: "分组", panel: <input aria-label="搜索字段" /> }]
      }
    />
  );
  const { container, rerender } = render(menu(false));
  await click(button(await openMenu(container, "更多"), "分组"));
  const editor = popup("分组");
  const input = labelled(editor, "搜索字段");
  const exit = deferred<void>();
  Object.defineProperty(editor, "getAnimations", { value: () => [{ finished: exit.promise }] });
  rerender(menu(true));
  expect(editor.contains(input)).toBe(true);
  expect(editor.getAttribute("aria-hidden")).toBe("true");
  await act(async () => exit.resolve());
  expect(editor.isConnected).toBe(false);
});

test("卡片转为忙碌时打开的浮层与就地编辑就此关闭，恢复后不会自己弹回来", async () => {
  const { host } = recorder({ dimensions });
  const { container, rerender } = render(<CrystalBoxCard payload={base} host={host} />);
  const settle = async (busy: boolean) => {
    rerender(<CrystalBoxCard payload={base} host={{ ...host, busy }} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 0));
    });
  };
  await openPill(container, "观察时点", "选择观察时点");
  await settle(true);
  expect(popupOpen("选择观察时点")).toBe(false);
  await settle(false);
  expect(popupOpen("选择观察时点")).toBe(false);

  await click(pill(container, "职级"));
  expect(container.querySelector('[data-card-layer="inline"]')).not.toBeNull();
  await settle(true);
  await settle(false);
  expect(container.querySelector('[data-card-layer="inline"]')).toBeNull();
});

test("桌面工具栏进入重算即结束编辑，无可筛选维度时仍有焦点落点", async () => {
  const target = createRef<HTMLButtonElement>();
  const { host } = recorder();
  const toolbar = (busy: boolean, options = dimensions) => (
    <QueryActionRef value={target}>
      <CardToolbar compact={false}>
        {
          queryControls({
            tools: "toolbar",
            payload: base,
            host: { ...host, busy, dimensions: options },
          }).settings
        }
      </CardToolbar>
    </QueryActionRef>
  );
  const { container, rerender } = render(toolbar(false));
  expect(target.current?.getAttribute("aria-label")).toBe("添加筛选");
  await click(labelled(container, "选择观察时点"));
  expect(popupOpen("选择观察时点")).toBe(true);
  rerender(toolbar(true));
  expect(popupOpen("选择观察时点")).toBe(false);
  rerender(toolbar(false));
  expect(popupOpen("选择观察时点")).toBe(false);
  rerender(toolbar(false, []));
  act(() => target.current?.focus());
  expect(document.activeElement).toBe(labelled(container, "选择观察时点"));
});

const pickColumn = async (scope: ParentNode, title: string) => click(button(scope, title));

test("布尔参数用中文显示，切换时直接提交布尔值，只读时只显示当前值", async () => {
  const card = (value: boolean) =>
    calledWith(pointCard, {
      bound_args: { remote: { type: "boolean", title: "含远程办公", value } },
    });
  const { patches, host } = recorder();
  const { container, rerender } = render(<CrystalBoxCard payload={card(false)} host={host} />);
  for (const value of [false, true]) {
    rerender(<CrystalBoxCard payload={card(value)} host={host} />);
    const control = labelled(container, "含远程办公");
    expect(control.getAttribute("role")).toBe("switch");
    expect(control.getAttribute("aria-checked")).toBe(String(value));
    expect(control.textContent).toEndWith(value ? "是" : "否");
    await click(control);
    expect(container.querySelector('[data-card-layer="inline"]')).toBeNull();
  }
  expect(patches).toEqual([
    { measure: "headcount", params: { remote: true } },
    { measure: "headcount", params: { remote: false } },
  ]);
  rerender(<CrystalBoxCard payload={card(false)} host={{ ...host, busy: true }} />);
  expect(labelled(container, "含远程办公").hasAttribute("disabled")).toBe(true);
  rerender(<CrystalBoxCard payload={card(true)} />);
  const controls = labelled(container, "查询控件");
  expect(controls.textContent).toContain("含远程办公是");
  expect(controls.textContent).not.toMatch(/true|false/);
  expect(controls.querySelector('[role="switch"]')).toBeNull();
});

test("多项默认口径共用一个入口，改动的条件可以直接看到和复位", async () => {
  const withDefaults = calledWith(pointCard, {
    bound_args: {
      level: { type: "string", title: "职级", value: "P5", has_default: true },
      remote: { type: "boolean", title: "含远程办公", value: false, has_default: true },
      parttime: { type: "boolean", title: "含兼职", value: true, has_default: true },
    },
  });
  const { host, patches } = recorder();
  const { container, rerender } = render(<CrystalBoxCard payload={withDefaults} host={host} />);
  expect(pill(container, "默认口径").textContent).toContain("3 项");
  expect(container.querySelector('[role="switch"]')).toBeNull();
  const panel = await openPill(container, "默认口径", "默认口径");
  expect(panel.textContent).toContain("职级P5");
  await click(labelled(panel, "含远程办公"));
  expect(popupOpen("默认口径")).toBe(false);
  expect(patches).toEqual([{ measure: "headcount", params: { remote: true } }]);
  const changed = calledWith(
    withView(withDefaults, {
      metrics: [{ ...withDefaults.view_spec.metrics[0]!, params: { remote: true } }],
    }),
    {
      bound_args: {
        ...withDefaults.reading.uses.headcount!.bound_args,
        remote: { type: "boolean", title: "含远程办公", value: true, has_default: true },
      },
    },
  );
  rerender(<CrystalBoxCard payload={changed} host={host} />);
  expect(pill(container, "默认口径").textContent).toContain("2 项");
  expect(labelled(container, "含远程办公").getAttribute("aria-checked")).toBe("true");
  await click(labelled(container, "恢复默认值 含远程办公"));
  expect(patches.at(-1)).toEqual({ measure: "headcount", params: { remote: null } });
  rerender(<CrystalBoxCard payload={withDefaults} />);
  const read = await openPill(container, "默认口径", "默认口径");
  expect(read.textContent).toContain("含远程办公否");
  expect(read.querySelector("button")).toBeNull();
});

test("金额筛选从选列到重开均指向汇总前的明细基本单位", async () => {
  const field = {
    key: "amount",
    title: "金额",
    scalar: "number",
    groupable: false,
    value_unit: { symbol: "元" },
  } as const;
  const { host, patches } = recorder({ dimensions: [field] });
  const { container, rerender } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const editor = await openPill(container, "筛选", "添加筛选");
  await pickColumn(editor, "明细 · 金额（元）");
  await click(button(editor, "大于等于"));
  expect(editor.textContent).toContain("汇总前按明细筛选");
  await type(labelled(editor, "明细 · 金额（元）边界"), "100000");
  await submit(editor);
  const filter = { column: field.key, op: "gte", value: 100000 } as const;
  expect(patches).toEqual([{ filters: [filter] }]);
  const payload = {
    ...withView(pointCard, { filters: [filter] }),
    run_facts: {
      ...pointCard.run_facts,
      view_filters: [{ filter, title: field.title, value_unit: field.value_unit }],
    },
  };
  rerender(<CrystalBoxCard payload={payload} host={{ edit: host.edit }} />);
  const chip = container.querySelector("[data-filter-chip]")!;
  expect(chip.textContent).toContain("明细 · 金额（元）≥100000");
  await click(button(chip, "金额"));
  const reopened = popup("编辑筛选 金额");
  expect((labelled(reopened, "明细 · 金额（元）边界") as HTMLInputElement).value).toBe("100000");
});

test("同一排除条件在只读卡使用运行时标题，移除后可从筛选列表重新添加", async () => {
  const filter: ViewFilter = { column: "job_family", op: "not_in", values: ["技术", "运营"] };
  const payload = {
    ...withView(pointCard, { filters: [filter] }),
    run_facts: { ...pointCard.run_facts, view_filters: [{ filter, title: "岗位序列" }] },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  expect(container.querySelector("[data-filter-chip]")?.textContent).toBe(
    "岗位序列 排除 技术、运营",
  );
  const { patches, host } = recorder({ dimensions });
  rerender(<CrystalBoxCard payload={payload} host={host} />);
  await click(labelled(container, "移除筛选 岗位序列"));
  expect(patches).toEqual([{ filters: [] }]);
  rerender(<CrystalBoxCard payload={pointCard} host={host} />);
  const editor = await openPill(container, "筛选", "添加筛选");
  await click(button(editor, "岗位序列"));
  await click(button(editor, "排除"));
  await click(button(editor, "技术"));
  await click(button(editor, "运营"));
  expect(editor.textContent).toContain("排除 2 项");
  await submit(editor);
  expect(patches.at(-1)).toEqual({ filters: [filter] });
});

test("直接编辑已有筛选时，更换字段和返回是不同的操作", async () => {
  const filters: ViewFilter[] = [{ column: "job_family", op: "eq", value: "技术" }];
  const { patches, host } = recorder({ dimensions });
  const { container } = render(
    <CrystalBoxCard payload={withView(pointCard, { filters })} host={host} />,
  );
  await click(button(container.querySelector("[data-filter-chip]")!, "技术"));
  const editor = popup("编辑筛选 岗位序列");
  await click(labelled(editor, "更换筛选字段，当前为岗位序列"));
  expect(editor.textContent).toContain("选择要筛选的列");
  expect(button(editor, "部门")).toBeTruthy();
  expect(patches).toEqual([]);
});

test("切片对照只替换所选列的筛选，也可仅解除对照侧该列的限制", async () => {
  const held: ViewFilter = { column: "tenure_years", op: "gte", value: 3 };
  const prior: ViewFilter = { column: "job_family", op: "not_in", values: ["技术", "运营"] };
  const { patches, host } = recorder({ dimensions });
  const { container } = render(
    <CrystalBoxCard payload={withView(pointCard, { filters: [prior, held] })} host={host} />,
  );
  const compare = async () => {
    const editor = await openPill(container, "对比", "选择对比方式");
    await click(button(editor, "切片对照"));
    await click(labelled(editor, "返回对比方式"));
    await click(button(editor, "切片对照"));
    expect(editor.textContent).toContain("保留其他列的筛选");
    await click(button(editor, "岗位序列"));
    return editor;
  };
  const editor = await compare();
  expect(button(labelled(editor, "筛选方式"), "排除").getAttribute("aria-pressed")).toBe("true");
  await click(button(editor, "技术"));
  await submit(editor);
  await click(button(await compare(), "对照侧不限岗位序列"));
  expect(patches).toEqual([
    { compare_to: { filters: [{ column: "job_family", op: "neq", value: "运营" }, held] } },
    { compare_to: { filters: [held] } },
  ]);
});

const listing =
  (values: Scalar[], truncated = false) =>
  async (column: string): Promise<DimensionValues> => ({ column, values, truncated });

async function filterEditor(host: CardHost, title: string) {
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const editor = await openPill(container, "筛选", "添加筛选");
  await pickColumn(editor, title);
  return popup("添加筛选");
}

test("候选值未列全时既可勾选也可直接输入其余取值，两者合并去重后提交", async () => {
  const listed = Array.from({ length: MAX_DIMENSION_CANDIDATES }, (_, i) => `城市${i}`);
  const { patches, host } = recorder({ dimensions, listDimensionValues: listing(listed, true) });
  const editor = await filterEditor(host, "部门");
  expect(editor.textContent).toContain(`仅列出前 ${MAX_DIMENSION_CANDIDATES} 项`);
  await click(button(editor, "城市6"));
  await type(labelled(editor, "输入部门取值"), "仁川");
  await click(button(editor, "清空选择"));
  expect((labelled(editor, "输入部门取值") as HTMLInputElement).value).toBe("");
  expect((button(editor, "应用筛选") as HTMLButtonElement).disabled).toBe(true);
  await click(button(editor, "城市7"));
  await type(labelled(editor, "输入部门取值"), "漠河，城市7");
  await submit(editor);
  expect(patches).toEqual([
    { filters: [{ column: "dept_name", op: "in", values: ["城市7", "漠河"] }] },
  ]);
  cleanup();

  const short = recorder({ dimensions, listDimensionValues: listing(listed) });
  const complete = await filterEditor(short.host, "部门");
  expect(complete.querySelector('[aria-label="输入部门取值"]')).toBeNull();
  await type(labelled(complete, "搜索部门取值"), "不存在");
  expect(complete.textContent).toContain("没有匹配的取值");
  cleanup();

  const none = recorder({ dimensions, listDimensionValues: listing([]) });
  expect((await filterEditor(none.host, "部门")).textContent).toContain("暂无可选取值");
});

test("候选值读取失败时说明原因，并仍可直接输入取值完成筛选", async () => {
  const { patches, host } = recorder({
    dimensions,
    listDimensionValues: async () => {
      throw new Error("候选值服务暂不可用");
    },
  });
  const editor = await filterEditor(host, "部门");
  expect(editor.querySelector('[role="alert"]')?.textContent).toBe("候选值服务暂不可用");
  expect((exact(editor, "应用筛选") as HTMLButtonElement).disabled).toBe(true);
  await type(labelled(editor, "输入部门取值"), "平台组");
  await submit(editor);
  expect(patches).toEqual([{ filters: [{ column: "dept_name", op: "eq", value: "平台组" }] }]);
});

test("选列按名称或列名搜索；返回选列时搜索词清空；边界输入按回车提交", async () => {
  const many = [
    ...dimensions,
    ...["city", "level", "tier"].map((key) => ({
      key,
      title: `列 ${key.toUpperCase()}`,
      scalar: "string" as const,
      groupable: true,
    })),
  ];
  const { patches, host } = recorder({ dimensions: many });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const editor = await openPill(container, "筛选", "添加筛选");
  const input = labelled(editor, "搜索列");
  fireEvent.compositionStart(input);
  await type(input, "不存在");
  expect(editor.textContent).toContain("司龄");
  fireEvent.compositionEnd(input);
  expect(editor.textContent).toContain("没有匹配的列");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(editor.textContent).toContain("司龄");
  await type(labelled(editor, "搜索列"), "tenure_");
  expect(editor.textContent).toContain("司龄");
  expect(editor.textContent).not.toContain("部门");
  await pickColumn(editor, "司龄");
  await click(button(editor, "司龄"));
  expect((labelled(editor, "搜索列") as HTMLInputElement).value).toBe("");
  expect(editor.textContent).toContain("部门");

  await pickColumn(editor, "司龄");
  await click(button(labelled(editor, "筛选方式"), "大于等于"));
  await type(labelled(editor, "司龄边界"), "3");
  await submit(editor);
  expect(patches).toEqual([{ filters: [{ column: "tenure_years", op: "gte", value: 3 }] }]);
});

test("宿主不认识的列按已有取值识别类型：布尔筛选以是与否供选", async () => {
  const filters: ViewFilter[] = [{ column: "is_remote", op: "eq", value: true }];
  const { patches, host } = recorder({ dimensions });
  const { container } = render(
    <CrystalBoxCard payload={withView(pointCard, { filters })} host={host} />,
  );
  await click(button(container.querySelector('[data-filter-chip="is_remote"]')!, "是"));
  const editor = popup("编辑筛选 is_remote");
  await click(exact(editor, "是"));
  await click(exact(editor, "否"));
  await submit(editor);
  expect(patches).toEqual([{ filters: [{ column: "is_remote", op: "eq", value: false }] }]);
});

test("声明了取值顺序的列可按范围筛选：边界只能从声明取值里单选，不能输入", async () => {
  const { patches, host } = recorder({ dimensions });
  const editor = await filterEditor(host, "岗位序列");
  const modes = labelled(editor, "筛选方式");
  expect(modes.textContent).toContain("不低于");
  await click(button(editor, "技术"));
  await click(button(editor, "运营"));
  await click(button(modes, "不低于"));
  // Two picked members are no bound; the declared values are the only choices.
  const bounds = labelled(editor, "岗位序列边界");
  expect(editor.querySelector("input")).toBeNull();
  expect(Array.from(bounds.querySelectorAll("button"), (b) => b.textContent)).toEqual([
    "技术",
    "产品",
    "运营",
  ]);
  expect(bounds.querySelector('[aria-pressed="true"]')).toBeNull();
  expect((exact(editor, "应用筛选") as HTMLButtonElement).disabled).toBe(true);
  await click(button(bounds, "运营"));
  await click(button(bounds, "产品"));
  expect(bounds.querySelector('[aria-pressed="true"]')?.textContent).toBe("产品");
  await submit(editor);
  expect(patches).toEqual([{ filters: [{ column: "job_family", op: "gte", value: "产品" }] }]);
  cleanup();

  const filters: ViewFilter[] = [{ column: "job_family", op: "lt", value: "运营" }];
  const edited = recorder({ dimensions });
  const { container } = render(
    <CrystalBoxCard payload={withView(pointCard, { filters })} host={edited.host} />,
  );
  const chip = container.querySelector('[data-filter-chip="job_family"]')!;
  expect(chip.textContent).toContain("岗位序列<运营");
  await click(chip.querySelector("button")!);
  const reopened = popup("编辑筛选 岗位序列");
  expect(
    labelled(reopened, "岗位序列边界").querySelector('[aria-pressed="true"]')?.textContent,
  ).toBe("运营");
  await click(button(reopened, "技术"));
  await submit(reopened);
  expect(edited.patches).toEqual([
    { filters: [{ column: "job_family", op: "lt", value: "技术" }] },
  ]);
});

test("内容相同的两条筛选各有自己的胶囊，移除其一不影响另一条", async () => {
  const twin: ViewFilter = { column: "org_name", op: "eq", value: "Org A" };
  const other: ViewFilter = { column: "dept_name", op: "eq", value: "研发部" };
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { patches, host } = recorder({ dimensions });
    const { container } = render(
      <CrystalBoxCard
        payload={withView(pointCard, { filters: [twin, other, twin] })}
        host={host}
      />,
    );
    expect(container.querySelectorAll("[data-filter-chip]").length).toBe(3);
    await click(container.querySelectorAll('[aria-label="移除筛选 组织"]')[1]!);
    expect(patches).toEqual([{ filters: [twin, other] }]);
    expect(errors.mock.calls.filter(([text]) => String(text).includes("same key"))).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});

test("季度与年度区间在观察时点浮层里原样往返；输入框不限定数字键盘", async () => {
  for (const clock of [
    { kind: "range", from: "2025-Q3", to: "2026-Q3", grain: "quarter" },
    { kind: "range", from: "2024", to: "2026", grain: "year" },
  ] as const) {
    const { patches, host } = recorder();
    const { container } = render(<CrystalBoxCard payload={{ ...base, clock }} host={host} />);
    const menu = await openPill(container, "观察时点", "选择观察时点");
    const [from, to] = Array.from(menu.querySelectorAll("input"));
    expect([from!.value, to!.value]).toEqual([clock.from, clock.to]);
    for (const input of [from!, to!]) expect(input.getAttribute("inputmode")).toBeNull();
    await submit(menu);
    expect(patches).toEqual([{ clock }]);
    cleanup();
  }
});

test("交叉分组搜索无匹配仍保留草稿，清空后可重新选择", async () => {
  const extra = Array.from({ length: 5 }, (_, i) => ({
    ...dimensions[0]!,
    key: `field_${i}`,
    title: `字段${i}`,
  }));
  const { host, patches } = recorder({ dimensions: [...dimensions, ...extra] });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  const menu = await openPill(container, "分组", "选择分组维度");
  const search = labelled(menu, "搜索分组字段");
  await click(button(menu, "交叉分组"));
  await type(search, "DEPT");
  await click(button(menu, "部门"));
  await type(search, "不存在");
  expect(menu.textContent).toContain("没有匹配的字段");
  await type(search, "");
  expect(button(menu, "部门").textContent).toBe("部门2");
  await click(button(menu, "清空选择"));
  expect(document.activeElement).toBe(button(menu, "交叉分组"));
  await click(button(menu, "部门"));
  await click(button(menu, "组织"));
  expect(patches).toEqual([]);
  await click(button(menu, "应用"));
  expect(patches).toEqual([{ group_by: ["dept_name", "org_name"] }]);
});

test("已有交叉分组展示顺序，编辑时可移除并重新排序", async () => {
  const { host, patches } = recorder({ dimensions });
  const crossed = render(
    <CrystalBoxCard
      payload={calledWith(withView(regroupable, { group_by: ["job_family", "org_name"] }), {
        grouping: { value: ["job_family", "org_name"] },
        bound_args: {
          ...regroupable.reading.uses.headcount!.bound_args,
        },
      })}
      host={host}
    />,
  );
  const menu = await openPill(crossed.container, "分组", "选择分组维度");
  expect(button(menu, "组织").textContent).toBe("组织2");
  expect(button(menu, "岗位序列").textContent).toBe("岗位序列1");
  await click(button(menu, "交叉分组"));
  await click(button(menu, "岗位序列"));
  expect(button(menu, "组织").textContent).toBe("组织1");
  await click(button(menu, "岗位序列"));
  expect(patches).toEqual([]);
  await click(button(menu, "应用"));
  expect(patches).toEqual([{ group_by: ["org_name", "job_family"] }]);
});

test("只改主排序或数量时保留次要排序；同列升为主排序时不重复", async () => {
  const { patches, host } = recorder();
  const payload = withView(pointCard, {
    sort: [
      { column: "headcount", direction: "desc" },
      { column: "leave_rate", direction: "asc" },
      { column: "org_name", direction: "asc" },
    ],
  });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const open = () => openPill(container, "排名", "排名与前 N 项");
  let menu = await open();
  expect(menu.textContent).toContain("相同时再按离职率、组织排序");
  await type(menu.querySelector("input")!, "5");
  await submit(menu);
  menu = await open();
  await click(button(labelled(menu, "排名依据"), "离职率"));
  await submit(menu);
  menu = await open();
  await click(button(labelled(menu, "排名依据"), "默认顺序"));
  await submit(menu);
  expect(patches).toEqual([
    { sort: payload.view_spec.sort!, limit: 5 },
    {
      sort: [
        { column: "leave_rate", direction: "desc" },
        { column: "org_name", direction: "asc" },
      ],
      limit: null,
    },
    { sort: [], limit: null },
  ]);
});

test("数量无效时以可见的中文提示说明，按回车也不提交", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "排名", "排名与前 N 项");
  expect(menu.querySelector('[role="alert"]')).toBeNull();
  for (const bad of ["0", "10001", "abc", "1.5"]) {
    await type(menu.querySelector("input")!, bad);
    const alert = menu.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe("请输入 1–10000 的整数，留空看全部");
    expect(menu.querySelector("input")!.getAttribute("aria-describedby")).toBe(alert.id);
    await submit(menu);
  }
  expect(patches).toEqual([]);
});

test("跨多个时点时不提供数量限制，因为它会截断分组；已有的限制仍可清除", async () => {
  const { patches, host } = recorder();
  const free = render(<CrystalBoxCard payload={trend} host={host} />);
  const menu = await openPill(free.container, "排名", "排名");
  expect(menu.querySelector("input")).toBeNull();
  await click(button(labelled(menu, "排名依据"), "在职人数"));
  await submit(menu);
  expect(patches).toEqual([{ sort: [{ column: "headcount", direction: "desc" }], limit: null }]);
  cleanup();

  const limited = render(<CrystalBoxCard payload={withView(trend, { limit: 4 })} host={host} />);
  const lift = await openPill(limited.container, "排名", "排名与前 N 项");
  await type(lift.querySelector("input")!, "");
  await submit(lift);
  expect(patches.at(-1)).toEqual({ sort: [], limit: null });
});

test("宿主目录里没有的指标以卡片自己的名称出现，不露编号", async () => {
  const { host } = recorder({ availableMetrics: [{ id: "leave_rate", title: "离职率" }] });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  const menu = await openPill(container, "指标", "增减指标");
  expect(menu.querySelector("li")?.textContent).toContain(regroupable.title);
  expect(menu.textContent).not.toContain("headcount_by_org");
});

test("含局部指标的卡片在增减与调序时完整保留 local 引用字段，不混入全局目录", async () => {
  const localRef = {
    unit_id: "local_deadbeef",
    local: true as const,
    as: "custom_hc",
    params: { level: "P5" },
    measures: "primary" as const,
  };
  const payload: CrystalBoxPayload = {
    ...regroupable,
    title: "研发部定制人数",
    trust_badge: "draft",
    view_spec: {
      ...regroupable.view_spec,
      metrics: [localRef],
    },
    reading: {
      ...regroupable.reading,
      measures: [
        {
          key: "custom_hc",
          title: "研发部定制人数",
          formula: { t: "use", key: "custom_hc", fp: "u1" },
        },
      ],
      uses: {
        custom_hc: {
          ...regroupable.reading.uses.headcount!,
          key: "custom_hc",
          unit_id: "local_deadbeef",
          version: "local",
          local: true,
          title: "研发部定制人数",
          status: "draft",
        },
      },
    },
  };
  const { patches, host } = recorder({
    availableMetrics: [
      { id: "leave_rate", title: "离职率" },
      { id: "local_deadbeef", title: "同名干扰项" },
    ],
  });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const menu = await openPill(container, "指标", "增减指标");
  const firstItem = menu.querySelector("li")!;
  expect(firstItem.textContent).toContain("研发部定制人数");
  expect(firstItem.textContent).toContain("临时");
  expect(firstItem.textContent).not.toContain("local_deadbeef");
  expect(firstItem.textContent).not.toContain("同名干扰项");
  await click(button(menu, "离职率"));
  await click(labelled(menu, "上移 离职率"));
  await click(button(menu, "更新指标"));
  expect(patches).toEqual([{ metrics: [{ unit_id: "leave_rate" }, localRef] }]);
});

test("只限定一个部门时，组织范围写出部门名称", () => {
  const { host } = recorder({ orgDirectory });
  const { container } = render(
    <CrystalBoxCard
      payload={{
        ...pointCard,
        department_labels: { d2: "平台组" },
        view_spec: {
          ...pointCard.view_spec,
          org_scope: [{ kind: "scoped", department_ids: ["d2"] }],
        },
      }}
      host={host}
    />,
  );
  expect(pill(container, "组织范围").textContent).toContain("平台组");
});

test("卡片忙碌时，凡是针对当前结果的页眉动作一律停用，收在菜单里的也不例外", async () => {
  const calls: string[] = [];
  const act = (name: string) => () => void calls.push(name);
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{
        busy: true,
        exportCsv: act("export"),
        pinToBoard: act("pin"),
        saveView: act("save"),
        saveMetric: act("saveMetric"),
        certify: act("certify"),
      }}
    />,
  );
  const menu = await openMenu(container, "更多操作");
  for (const name of ["添加到看板", "存为视图", "存为个人指标", "发布为官方指标", "导出 CSV"]) {
    const entry = exact(menu, name) as HTMLButtonElement;
    expect(entry.disabled, name).toBe(true);
    await click(entry);
  }
  expect(calls).toEqual([]);
});

test("读取候选值途中返回选列即中止请求", async () => {
  const pending = deferred<DimensionValues>();
  const signals: AbortSignal[] = [];
  const { host } = recorder({
    dimensions,
    listDimensionValues: (_, signal) => {
      signals.push(signal);
      return pending.promise;
    },
  });
  const editor = await filterEditor(host, "部门");
  await click(button(editor, "部门"));
  expect(signals.map((signal) => signal.aborted)).toEqual([true]);
});

function rankedEditor(capabilities: CardHost) {
  const patches: ViewEditPatch[] = [];
  let choose: ((value: RankingConflict) => void) | undefined;
  const host: CardHost = {
    ...capabilities,
    edit: (patch, onConflict) => {
      patches.push(patch);
      choose = onConflict;
    },
  };
  const conflict = async (value: RankingConflict) => {
    expect(popupOpen("重新选择排名依据")).toBe(false);
    await act(async () => choose!(value));
    return popup("重新选择排名依据");
  };
  return { host, patches, conflict };
}

test("删除前 N 的排序列时，取消不改查询，改按保留列或取消前 N 与原编辑同时提交", async () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    reading: {
      ...pointCard.reading,
      uses: {
        ...pointCard.reading.uses,
        leave_rate: {
          ...pointCard.reading.uses.leave_rate!,
          unit_id: "leave_rate",
          title: "离职率",
          site: { step: "leave_rate" },
        },
      },
    },
    view_spec: {
      ...pointCard.view_spec,
      metrics: [...pointCard.view_spec.metrics, { unit_id: "leave_rate" }],
      sort: [{ column: "leave_rate", direction: "desc" }],
      limit: 1,
    },
  };
  const { host, patches, conflict } = rankedEditor({
    availableMetrics: [{ id: "leave_rate", title: "离职率" }],
  });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const remove = async () => {
    const menu = await openPill(container, "指标", "增减指标");
    await click(labelled(menu, "移除 离职率"));
    await click(button(menu, "更新指标"));
    return conflict({
      limit: 1,
      removed: ["leave_rate"],
      options: [{ key: "headcount", title: "在职人数" }],
    });
  };
  const first = await remove();
  const patch = { metrics: pointCard.view_spec.metrics };
  expect(patches).toEqual([patch]);
  expect(first.textContent).toContain("离职率");
  await click(button(first, "放弃修改"));
  expect(patches).toEqual([patch]);
  await click(labelled(await remove(), "按在职人数降序"));
  expect(patches).toEqual([
    patch,
    patch,
    { metrics: pointCard.view_spec.metrics, sort: [{ column: "headcount", direction: "desc" }] },
  ]);
  await click(button(await remove(), "同时取消前 1 项"));
  expect(patches.at(-1)).toEqual({ metrics: pointCard.view_spec.metrics, limit: null });
});

test("逐月汇总切换或清除追加分组时始终保留月份", async () => {
  const groups = ["month", "org_name"];
  const payload = calledWith(withView(regroupable, { group_by: groups }), {
    grouping: { value: groups, required: ["month"] },
    bound_args: {},
  });
  payload.columns = [
    { key: "month", title: "月份", scalar: "date", role: "dimension", suppressible: false },
    ...payload.columns,
  ];
  const { host, patches } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const menu = await openPill(container, "分组", "选择分组维度");
  expect(menu.textContent).toContain("保留月份");
  await click(exact(menu, "部门"));
  await click(button(await openPill(container, "分组", "选择分组维度"), "不追加分组"));
  expect(patches).toEqual([{ group_by: ["month", "dept_name"] }, { group_by: ["month"] }]);
});

test("切换分组使次级排序键消失时，也先选择前 N 的排名依据", async () => {
  const payload = withView(regroupable, {
    limit: 2,
    sort: [
      { column: "headcount", direction: "desc" },
      { column: "org_name", direction: "asc" },
    ],
  });
  const { host, patches, conflict } = rankedEditor({ dimensions });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const group = await openPill(container, "分组", "选择分组维度");
  await click(exact(group, "部门"));
  const prompt = await conflict({
    limit: 2,
    removed: ["org_name"],
    options: [{ key: "dept_name", title: "部门" }],
  });
  expect(prompt.textContent).toContain("组织");
  expect(patches).toEqual([{ group_by: ["dept_name"] }]);
  await click(labelled(prompt, "按部门升序"));
  expect(patches).toEqual([
    { group_by: ["dept_name"] },
    { group_by: ["dept_name"], sort: [{ column: "dept_name", direction: "asc" }] },
  ]);
});

test("新指标的排名候选只取自冲突响应，不补回旧维度和目录猜测的列", async () => {
  const payload = withView(pointCard, {
    limit: 1,
    sort: [{ column: "headcount", direction: "desc" }],
  });
  const { host, patches, conflict } = rankedEditor({
    availableMetrics: [{ id: "monthly_hires", title: "入职人数", primary_measure: "old_hires" }],
  });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const menu = await openPill(container, "指标", "增减指标");
  await click(button(menu, "入职人数"));
  await click(labelled(menu, "移除 在职人数（按组织）"));
  await click(button(menu, "更新指标"));
  const ranking = await conflict({
    limit: 1,
    removed: ["headcount"],
    options: [
      { key: "job_level", title: "职级" },
      { key: "hire_count", title: "本月入职人数" },
    ],
  });
  expect(ranking.textContent).toContain("职级");
  expect(ranking.querySelector('[aria-label="按组织升序"]')).toBeNull();
  expect(ranking.querySelector('[aria-label="按入职人数降序"]')).toBeNull();
  await click(labelled(ranking, "按本月入职人数降序"));
  expect(patches).toEqual([
    { metrics: [{ unit_id: "monthly_hires" }] },
    {
      metrics: [{ unit_id: "monthly_hires" }],
      sort: [{ column: "hire_count", direction: "desc" }],
    },
  ]);
});

test("多指标卡按调用列出所有有效参数，默认值与手动设置读法一致，同名参数只改指定指标", async () => {
  const first = pointCard.reading.uses.headcount!;
  const second = {
    ...first,
    key: "other",
    site: { step: "other" },
    title: "人数对照",
    bound_args: { level: { ...first.bound_args.level!, value: "P6" } },
  };
  const payload = {
    ...pointCard,
    reading: { ...pointCard.reading, uses: { headcount: first, other: second } },
    view_spec: {
      ...pointCard.view_spec,
      metrics: [
        { unit_id: first.unit_id, params: { level: "P5" } },
        { unit_id: first.unit_id, as: "other" },
      ],
    },
  };
  const { host, patches } = recorder();
  const { container, rerender } = render(<CrystalBoxCard payload={payload} host={host} />);
  const bar = container.querySelector('[aria-label="查询控件"]')!;
  expect(bar.textContent).toContain("P5");
  expect(bar.textContent).toContain("P6");
  await click(button(bar, "人数对照"));
  await type(bar.querySelector("input")!, "P7");
  await submit(bar);
  expect(patches).toEqual([{ measure: "other", params: { level: "P7" } }]);
  rerender(<CrystalBoxCard payload={payload} />);
  expect(labelled(container, "查询控件").textContent).toContain("P5");
  expect(labelled(container, "查询控件").textContent).toContain("P6");
  rerender(<ReadingCard payload={payload} frame="standard" />);
  const text = labelled(container, "生效条件").textContent;
  expect(text).toBe("在职人数（按组织）· 职级：P5 · 人数对照 · 职级：P6");
  rerender(
    <ReadingCard
      payload={withView(payload, {
        metrics: [
          { unit_id: first.unit_id },
          { unit_id: first.unit_id, as: "other", params: { level: "P6" } },
        ],
      })}
      frame="standard"
    />,
  );
  expect(labelled(container, "生效条件").textContent).toBe(text);
});

test("恢复默认值只清除有默认值的那次调用，必填参数和只读卡不提供清除", async () => {
  const first = pointCard.reading.uses.headcount!;
  const other = {
    ...first,
    key: "other",
    site: { step: "other" },
    title: "人数对照",
    bound_args: { level: { ...first.bound_args.level!, value: "P6", has_default: true as const } },
  };
  const payload = {
    ...pointCard,
    reading: { ...pointCard.reading, uses: { headcount: first, other } },
    view_spec: {
      ...pointCard.view_spec,
      metrics: [
        { unit_id: first.unit_id, params: { level: "P5" } },
        { unit_id: first.unit_id, as: "other", params: { level: "P6" } },
      ],
    },
  };
  const { host, patches } = recorder();
  const { container, rerender } = render(<CrystalBoxCard payload={payload} host={host} />);
  const selector = '[aria-label^="恢复默认值"]';
  expect(container.querySelectorAll(selector)).toHaveLength(1);
  await click(labelled(container, "恢复默认值 人数对照 · 职级"));
  expect(patches).toEqual([{ measure: "other", params: { level: null } }]);
  rerender(<CrystalBoxCard payload={payload} />);
  expect(container.querySelector(selector)).toBeNull();
});

const unifiedOrgDirectory: KernelOrgDirectoryView = {
  organizations: ["产品与技术事业部", "企业职能中心", "财务专项"],
  departments: [
    {
      department_id: "technology",
      department_name: "产品与技术事业部",
      department_id_path: "/technology/",
      organization: "产品与技术事业部",
      parent_id: null,
      tier_key: "organization",
      tier_label: "事业部",
      represents_org: "产品与技术事业部",
    },
    {
      department_id: "engineering",
      department_name: "工程研发",
      department_id_path: "/technology/engineering/",
      organization: "产品与技术事业部",
      parent_id: "technology",
      tier_key: "department",
      tier_label: "部门",
    },
    {
      department_id: "data",
      department_name: "数据分析",
      department_id_path: "/technology/engineering/data/",
      organization: "产品与技术事业部",
      parent_id: "engineering",
      tier_key: "sub_department",
      tier_label: "子部门",
    },
    {
      department_id: "corporate",
      department_name: "企业职能中心",
      department_id_path: "/corporate/",
      organization: "企业职能中心",
      parent_id: null,
      tier_key: "organization",
      tier_label: "事业部",
      represents_org: "企业职能中心",
    },
    {
      department_id: "finance",
      department_name: "财务",
      department_id_path: "/corporate/finance/",
      organization: "企业职能中心",
      parent_id: "corporate",
      tier_key: "department",
      tier_label: "部门",
    },
  ],
};

test("组织选择只提供本卡全部数据源能接受的范围，移除不适用项后可重新提交", async () => {
  const directory: KernelOrgDirectoryView = {
    ...unifiedOrgDirectory,
    standalone: [{ name: "财务专项", label: "独立核算项目", sources: ["cost", "plan"] }],
  };
  const staff = { id: "staff", title: "员工快照", level: "department" } as const;
  const cost = { id: "cost", title: "费用", level: "organization" } as const;
  const plan = { id: "plan", title: "计划", level: "organization" } as const;
  const open = async (sources: (typeof staff | typeof cost | typeof plan)[], selected = false) => {
    const { patches, host } = recorder({ orgDirectory: directory });
    const payload = {
      ...withView(
        pointCard,
        selected
          ? {
              org_scope: [
                { kind: "scoped", department_ids: ["engineering"], organizations: ["财务专项"] },
              ],
            }
          : {},
      ),
      controls: { org_sources: sources, dimensions: [], org_hierarchy: [], membership_only: false },
    };
    const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
    return { menu: await openPill(container, "组织范围", "选择组织范围"), patches };
  };
  const people = await open([staff]);
  expect(people.menu.textContent).not.toContain("财务专项");
  await click(labelled(people.menu, "展开 产品与技术事业部"));
  expect(people.menu.textContent).toContain("工程研发");
  cleanup();
  const finance = await open([cost, plan]);
  expect(finance.menu.textContent).toContain("独立核算项目");
  expect(finance.menu.textContent).not.toContain("其他组织");
  expect(finance.menu.textContent).toContain("仅支持按组织筛选");
  expect(finance.menu.querySelector("[aria-expanded]")).toBeNull();
  await type(labelled(finance.menu, "搜索组织"), "工程研发");
  expect(finance.menu.textContent).toContain("没有匹配的组织");
  await type(labelled(finance.menu, "搜索组织"), "财务");
  await click(button(finance.menu, "财务专项"));
  await click(button(finance.menu, "应用范围"));
  expect(finance.patches).toEqual([
    { org_scope: [{ kind: "scoped", organizations: ["财务专项"], department_ids: [] }] },
  ]);
  cleanup();
  const mixed = await open([staff, cost], true);
  expect(mixed.menu.querySelector("[aria-expanded]")).toBeNull();
  expect(mixed.menu.textContent).not.toContain("独立核算项目");
  expect((button(mixed.menu, "应用范围") as HTMLButtonElement).disabled).toBe(true);
  await click(labelled(mixed.menu, "移除部门 工程研发"));
  expect((button(mixed.menu, "应用范围") as HTMLButtonElement).disabled).toBe(true);
  await click(labelled(mixed.menu, "移除组织 财务专项"));
  expect(mixed.menu.textContent).not.toContain("财务专项");
  await click(button(mixed.menu, "产品与技术事业部"));
  await click(button(mixed.menu, "应用范围"));
  expect(mixed.patches).toEqual([
    { org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"], department_ids: [] }] },
  ]);
});

test("OrgPanel 统一单树：represents_org 映射 organizations、树外组织单列、父选禁用子孙并保留历史显式子勾选", async () => {
  const { patches, host } = recorder({ orgDirectory: unifiedOrgDirectory });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "组织范围", "选择组织范围");

  // Represented orgs live in the tree with tier_label; off-tree org sits under 其他组织.
  expect(menu.textContent).toContain("组织架构");
  expect(menu.textContent).toContain("其他组织");
  expect(menu.textContent).toContain("财务专项");
  expect(menu.textContent).toContain("事业部");
  expect(menu.textContent).not.toContain("历史数据按当时归属计算");
  // Represented org must not be duplicated in the standalone org section.
  expect(menu.textContent?.split("产品与技术事业部").length).toBe(2);

  await click(labelled(menu, "展开 产品与技术事业部"));
  await click(labelled(menu, "展开 工程研发"));
  await click(button(menu, "产品与技术事业部"));

  expect(menu.textContent).not.toContain(ORG_HISTORY_ATTRIBUTION_NOTE);
  await click(button(menu, "历史数据按当时归属计算"));
  expect(menu.textContent).toContain(ORG_HISTORY_ATTRIBUTION_NOTE);
  // Descendants become checked + disabled while expand/collapse buttons stay enabled.
  const engBtn = button(menu, "工程研发") as HTMLButtonElement;
  const dataBtn = button(menu, "数据分析") as HTMLButtonElement;
  expect(engBtn.getAttribute("aria-pressed")).toBe("true");
  expect(engBtn.disabled).toBe(true);
  expect(dataBtn.getAttribute("aria-pressed")).toBe("true");
  expect(dataBtn.disabled).toBe(true);
  expect((labelled(menu, "收起 工程研发") as HTMLButtonElement).disabled).toBe(false);

  // Clicking disabled descendant does not add it to department_ids.
  await click(engBtn);
  await click(button(menu, "财务专项"));
  await click(button(menu, "应用范围"));
  expect(patches).toEqual([
    {
      org_scope: [
        { kind: "scoped", organizations: ["产品与技术事业部", "财务专项"], department_ids: [] },
      ],
    },
  ]);
  cleanup();

  // Historical explicit child selection under a selected parent stays interactive and removable.
  const legacyPayload = withView(pointCard, {
    org_scope: [
      {
        kind: "scoped",
        organizations: ["产品与技术事业部"],
        department_ids: ["engineering"],
      },
    ],
  });
  const legacy = recorder({ orgDirectory: unifiedOrgDirectory });
  const legacyView = render(<CrystalBoxCard payload={legacyPayload} host={legacy.host} />);
  const legacyMenu = await openPill(legacyView.container, "组织范围", "选择组织范围");
  await click(labelled(legacyMenu, "展开 产品与技术事业部"));
  await click(labelled(legacyMenu, "展开 工程研发"));
  const legacyEng = button(legacyMenu, "工程研发") as HTMLButtonElement;
  const legacyData = button(legacyMenu, "数据分析") as HTMLButtonElement;
  expect(legacyEng.getAttribute("aria-pressed")).toBe("true");
  expect(legacyEng.disabled).toBe(false);
  expect(legacyData.getAttribute("aria-pressed")).toBe("true");
  expect(legacyData.disabled).toBe(true);
  // Search by tier_label keeps tree structure and disabled/enabled states consistent.
  await type(labelled(legacyMenu, "搜索组织或部门"), "子部门");
  expect(legacyMenu.textContent).toContain("产品与技术事业部");
  expect(legacyMenu.textContent).toContain("工程研发");
  expect(legacyMenu.textContent).toContain("数据分析");
  expect((button(legacyMenu, "数据分析") as HTMLButtonElement).disabled).toBe(true);
  expect((button(legacyMenu, "工程研发") as HTMLButtonElement).disabled).toBe(false);
  // Removing the explicit child keeps the parent selected.
  await click(button(legacyMenu, "工程研发"));
  await click(button(legacyMenu, "应用范围"));
  expect(legacy.patches).toEqual([
    {
      org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"], department_ids: [] }],
    },
  ]);
});

test("结果卡透传 orgDirectory 执行非均衡跳过下钻，并支持非组织多层级下钻与返回", async () => {
  const skipDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "dept_set", title: "部门集", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
  ];
  const skipHierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "dept_set", "department_name"],
      level_tiers: {
        organization_name: "organization",
        dept_set: "dept_set",
        department_name: "department",
      },
    },
  ];
  const payload = asTable(
    calledWith(
      {
        ...regroupable,
        view_spec: { ...regroupable.view_spec, group_by: ["organization_name"] },
        columns: [
          {
            key: "organization_name",
            title: "事业部",
            scalar: "string",
            role: "dimension",
            suppressible: false,
          },
          regroupable.columns[1]!,
        ],
        rows: [{ organization_name: { value: "企业职能中心" }, headcount: { value: 200 } }],
      },
      {
        grouping: { value: ["organization_name"] },
        bound_args: {},
      },
    ),
  );
  const { patches, host } = recorder({
    dimensions: skipDims,
    hierarchies: skipHierarchies,
    orgDirectory: unifiedOrgDirectory,
  });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const drillBtn = button(container, "企业职能中心");
  expect(drillBtn.title).toBe("下钻查看「企业职能中心」下级部门");
  await click(drillBtn);
  // 企业职能中心 has no dept_set children in unifiedOrgDirectory -> skips straight to department_name.
  expect(patches).toEqual([
    {
      group_by: ["department_name"],
      filters: [{ column: "organization_name", op: "eq", value: "企业职能中心" }],
    },
  ]);
});

test("OrgPanel 展示并允许显式移除已归档部门与遗留 represents_org 部门项，且不静默删掉", async () => {
  // 1. Historical archived department_id (`legacy_support`) is displayed as removable chip with label.
  const archivedPayload: CrystalBoxPayload = {
    ...pointCard,
    department_labels: { legacy_support: "旧版客服组" },
    view_spec: {
      ...pointCard.view_spec,
      org_scope: [{ kind: "scoped", department_ids: ["legacy_support"] }],
    },
  };
  const { patches, host } = recorder({ orgDirectory: unifiedOrgDirectory });
  const { container } = render(<CrystalBoxCard payload={archivedPayload} host={host} />);
  const menu = await openPill(container, "组织范围", "选择组织范围");
  const unavailable = menu.querySelector('[data-slot="org-unavailable"]')!;
  expect(unavailable).not.toBeNull();
  expect(unavailable.textContent).toContain("旧版客服组");
  expect(unavailable.textContent).toContain("历史范围");

  expect((button(menu, "应用范围") as HTMLButtonElement).disabled).toBe(true);
  await click(button(menu, "产品与技术事业部"));
  expect((button(menu, "应用范围") as HTMLButtonElement).disabled).toBe(true);
  expect(patches).toEqual([]);
  await click(labelled(menu, "移除部门 旧版客服组"));
  expect(menu.querySelector('[data-slot="org-unavailable"]')).toBeNull();
  await click(button(menu, "应用范围"));
  expect(patches.at(-1)).toEqual({
    org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"], department_ids: [] }],
  });
  cleanup();

  // 2. Legacy `department_ids: ["technology"]` (a `represents_org` node) is consistent:
  //    parent is NOT unchecked while children are disabled, shown as removable legacy chip,
  //    and checking the tree node writes only to `organizations`.
  const legacyRepPayload: CrystalBoxPayload = {
    ...pointCard,
    department_labels: { technology: "产品与技术事业部" },
    view_spec: {
      ...pointCard.view_spec,
      org_scope: [{ kind: "scoped", organizations: [], department_ids: ["technology"] }],
    },
  };
  const legacyRec = recorder({ orgDirectory: unifiedOrgDirectory });
  const legacyView = render(<CrystalBoxCard payload={legacyRepPayload} host={legacyRec.host} />);
  const legacyMenu = await openPill(legacyView.container, "组织范围", "选择组织范围");
  expect(legacyMenu.querySelector('[data-slot="org-unavailable"]')?.textContent).toContain(
    "历史部门项",
  );
  await click(labelled(legacyMenu, "展开 产品与技术事业部"));
  const treeTech = Array.from(
    legacyMenu.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
  ).find((b) => b.textContent?.includes("产品与技术事业部"))!;
  const treeEng = button(legacyMenu, "工程研发") as HTMLButtonElement;
  expect(treeTech.getAttribute("aria-pressed")).toBe("false");
  expect(treeEng.getAttribute("aria-pressed")).toBe("false");
  expect(treeEng.disabled).toBe(false);

  // Clicking the tree node selects `organizations`, disabling children while NOT silently deleting legacy `technology`.
  await click(treeTech);
  expect(treeTech.getAttribute("aria-pressed")).toBe("true");
  expect(treeEng.getAttribute("aria-pressed")).toBe("true");
  expect(treeEng.disabled).toBe(true);
  expect((button(legacyMenu, "应用范围") as HTMLButtonElement).disabled).toBe(true);
  await click(labelled(legacyMenu, "移除部门 产品与技术事业部"));
  await click(button(legacyMenu, "应用范围"));
  expect(legacyRec.patches).toEqual([
    {
      org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"], department_ids: [] }],
    },
  ]);
});

test("OrgPanel 5000 节点目录分页、搜索祖先不占命中配额且支持显示更多与取消父选", async () => {
  // Build 5000-node directory: 10 orgs * 500 depts (with deep chain under org 0).
  const departments: KernelOrgDirectoryView["departments"] = [];
  const organizations: string[] = [];
  for (let o = 0; o < 10; o++) {
    const orgName = `事业部${o}`;
    const orgId = `org_${o}`;
    organizations.push(orgName);
    departments.push({
      department_id: orgId,
      department_name: orgName,
      department_id_path: `/${orgId}/`,
      organization: orgName,
      parent_id: null,
      tier_key: "organization",
      tier_label: "事业部",
      represents_org: orgName,
    });
    for (let d = 0; d < 499; d++) {
      const id = `d_${o}_${d}`;
      const parentId = o === 0 && d > 0 && d < 8 ? `d_0_${d - 1}` : orgId;
      departments.push({
        department_id: id,
        department_name: o === 0 && d === 7 ? "深层目标节点" : `部门_${o}_${d}`,
        department_id_path: `/${orgId}/${id}/`,
        organization: orgName,
        parent_id: parentId,
        tier_key: "department",
        tier_label: "部门",
      });
    }
  }
  const largeDir: KernelOrgDirectoryView = { organizations, departments };
  const payload = withView(pointCard, {
    org_scope: [{ kind: "scoped", organizations: ["事业部0"], department_ids: ["d_0_0"] }],
  });
  const { patches, host } = recorder({ orgDirectory: largeDir });
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  const menu = await openPill(container, "组织范围", "选择组织范围");

  // Expand org_0 (> 200 visible rows) -> shows incremental 「显示更多」 button.
  await click(labelled(menu, "展开 事业部0"));
  const showMore = button(menu, "显示更多（还有");
  expect(showMore.textContent).toContain("个部门）");
  await click(showMore);

  // Unchecking parent 事业部0 keeps explicit child d_0_0 selected.
  await click(button(menu, "事业部0"));
  expect((button(menu, "部门_0_0") as HTMLButtonElement).getAttribute("aria-pressed")).toBe("true");
  expect((button(menu, "部门_0_0") as HTMLButtonElement).disabled).toBe(false);

  // Search for deep node retains full ancestor chain without truncating out the leaf.
  await type(labelled(menu, "搜索组织或部门"), "深层目标节点");
  expect(menu.textContent).toContain("事业部0");
  expect(menu.textContent).toContain("深层目标节点");

  // Broad search exceeding 200 matches offers incremental 「显示更多」 for matches.
  await type(labelled(menu, "搜索组织或部门"), "部门_1_");
  const moreMatches = button(menu, "显示更多（还有");
  expect(moreMatches.textContent).toContain("个匹配）");
  await click(moreMatches);

  await click(button(menu, "应用范围"));
  expect(patches).toEqual([
    { org_scope: [{ kind: "scoped", organizations: [], department_ids: ["d_0_0"] }] },
  ]);
});

test("双层级交叉表格与矩阵支持独立下钻、按行精确悬停提示与双返回按钮", async () => {
  const dualDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "dept_set", title: "部门集", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
    { key: "job_family_name", title: "职族", scalar: "string" as const, groupable: true },
    { key: "job_title", title: "职位名称", scalar: "string" as const, groupable: true },
  ];
  const dualHierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "dept_set", "department_name"],
      level_tiers: {
        organization_name: "organization",
        dept_set: "dept_set",
        department_name: "department",
      },
    },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  // Add a dept_set child under technology so technology drills to dept_set while corporate skips to department_name.
  const dirWithSet: KernelOrgDirectoryView = {
    ...unifiedOrgDirectory,
    departments: [
      ...unifiedOrgDirectory.departments,
      {
        department_id: "tech_set",
        department_name: "云平台群",
        department_id_path: "/technology/tech_set/",
        organization: "产品与技术事业部",
        parent_id: "technology",
        tier_key: "dept_set",
        tier_label: "部门集",
      },
    ],
  };

  // 1. Matrix view: row axis (organization_name) and col axis (job_family_name) both drillable with exact per-row hover titles.
  const matrixPayload = calledWith(
    {
      ...regroupable,
      view_spec: {
        ...regroupable.view_spec,
        group_by: ["organization_name", "job_family_name"],
      },
      columns: [
        {
          key: "organization_name",
          title: "事业部",
          scalar: "string",
          role: "dimension",
          suppressible: false,
        },
        {
          key: "job_family_name",
          title: "职族",
          scalar: "string",
          role: "dimension",
          suppressible: false,
        },
        regroupable.columns[1]!,
      ],
      rows: [
        {
          organization_name: { value: "产品与技术事业部" },
          job_family_name: { value: "软件工程" },
          headcount: { value: 120 },
        },
        {
          organization_name: { value: "产品与技术事业部" },
          job_family_name: { value: "财务" },
          headcount: { value: 15 },
        },
        {
          organization_name: { value: "企业职能中心" },
          job_family_name: { value: "财务" },
          headcount: { value: 40 },
        },
      ],
    },
    {
      grouping: { value: ["organization_name", "job_family_name"] },
      bound_args: {},
    },
  );
  const { patches, host } = recorder({
    dimensions: dualDims,
    hierarchies: dualHierarchies,
    orgDirectory: dirWithSet,
  });
  const { container } = render(<CrystalBoxCard payload={matrixPayload} host={host} />);
  expect(container.querySelector('[data-stage="matrix"]')).not.toBeNull();
  expect(button(container, "产品与技术事业部").title).toBe(
    "下钻查看「产品与技术事业部」下级部门集",
  );
  expect(button(container, "企业职能中心").title).toBe("下钻查看「企业职能中心」下级部门");
  expect(button(container, "软件工程").title).toBe("下钻查看「软件工程」下级职位名称");

  await click(button(container, "软件工程"));
  expect(patches).toEqual([
    {
      group_by: ["organization_name", "job_title"],
      filters: [{ column: "job_family_name", op: "eq", value: "软件工程" }],
    },
  ]);
  cleanup();

  // 2. Table view after both chains are drilled shows two independent back buttons.
  const drilledBoth = asTable(
    calledWith(
      {
        ...regroupable,
        view_spec: {
          ...regroupable.view_spec,
          group_by: ["department_name", "job_title"],
          filters: [
            { column: "organization_name", op: "eq", value: "产品与技术事业部" },
            { column: "job_family_name", op: "eq", value: "软件工程" },
          ],
        },
        columns: [
          {
            key: "department_name",
            title: "部门",
            scalar: "string",
            role: "dimension",
            suppressible: false,
          },
          {
            key: "job_title",
            title: "职位名称",
            scalar: "string",
            role: "dimension",
            suppressible: false,
          },
          regroupable.columns[1]!,
        ],
        rows: [
          {
            department_name: { value: "工程研发" },
            job_title: { value: "后端工程师" },
            headcount: { value: 60 },
          },
        ],
      },
      {
        grouping: { value: ["department_name", "job_title"] },
        bound_args: {},
      },
    ),
  );
  const backRec = recorder({
    dimensions: dualDims,
    hierarchies: dualHierarchies,
    orgDirectory: dirWithSet,
  });
  const backView = render(<CrystalBoxCard payload={drilledBoth} host={backRec.host} />);
  expect(button(backView.container, "返回事业部").title).toBe("产品与技术事业部 · 按部门");
  expect(button(backView.container, "返回职族").title).toBe("软件工程 · 按职位名称");
  await click(button(backView.container, "返回职族"));
  expect(backRec.patches).toEqual([
    {
      group_by: ["department_name", "job_family_name"],
      filters: [{ column: "organization_name", op: "eq", value: "产品与技术事业部" }],
    },
  ]);
});

test("现行目录为空时，持有历史组织范围的卡片仍可打开组织面板移除或清除范围", async () => {
  const emptyDir: KernelOrgDirectoryView = { organizations: [], departments: [] };
  const archivedPayload: CrystalBoxPayload = {
    ...pointCard,
    department_labels: { legacy_support: "旧版客服组" },
    view_spec: {
      ...pointCard.view_spec,
      org_scope: [{ kind: "scoped", department_ids: ["legacy_support"] }],
    },
  };
  const { patches, host } = recorder({ orgDirectory: emptyDir });
  const { container } = render(<CrystalBoxCard payload={archivedPayload} host={host} />);

  // Org capsule is interactive even though directory has 0 organizations and 0 departments.
  const menu = await openPill(container, "组织范围", "选择组织范围");
  expect(menu.querySelector('[data-slot="org-unavailable"]')?.textContent).toContain("旧版客服组");
  await click(labelled(menu, "移除部门 旧版客服组"));
  await click(button(menu, "应用范围"));
  expect(patches).toEqual([{ org_scope: null }]);
  cleanup();

  // Without an active org_scope, an empty directory remains non-editable (not offered under 添加).
  const noScopeRec = recorder({ orgDirectory: emptyDir });
  const noScopeView = render(<CrystalBoxCard payload={pointCard} host={noScopeRec.host} />);
  const addMenu = await openPill(noScopeView.container, "调整查询", "调整查询");
  expect(addMenu.textContent).not.toContain("组织范围");
});

test("CrystalBoxCard 下钻返回无损恢复原有 in/is_null 筛选，并支持布尔层级下钻显示中文", async () => {
  const dualDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
    { key: "job_family_name", title: "职族", scalar: "string" as const, groupable: true },
    { key: "job_title", title: "职位名称", scalar: "string" as const, groupable: true },
  ];
  const dualHierarchies: CardHierarchy[] = [
    { id: "org", title: "组织架构", levels: ["organization_name", "department_name"] },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  const makeTable = (
    groupBy: string[],
    filters: CrystalBoxPayload["view_spec"]["filters"],
    rows: CrystalBoxPayload["rows"],
  ) =>
    asTable(
      calledWith(
        {
          ...regroupable,
          view_spec: { ...regroupable.view_spec, group_by: groupBy, filters },
          columns: [
            ...groupBy.map((key) => ({
              key,
              title: dualDims.find((d) => d.key === key)?.title ?? key,
              scalar: "string" as const,
              role: "dimension" as const,
              suppressible: false,
            })),
            regroupable.columns[1]!,
          ],
          rows,
        },
        {
          grouping: { value: groupBy },
          bound_args: {},
        },
      ),
    );

  const initialFilters = [
    {
      column: "organization_name",
      op: "in" as const,
      values: ["产品与技术事业部", "企业职能中心"],
    },
  ];
  const step0 = makeTable(["organization_name", "job_family_name"], initialFilters, [
    {
      organization_name: { value: "产品与技术事业部" },
      job_family_name: { value: "软件工程" },
      headcount: { value: 120 },
    },
  ]);
  const { patches, apply, host } = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
  const visit0 = cardVisit(step0);
  const { container, rerender } = render(
    <CrystalBoxCard
      payload={visit0.payload}
      drillPath={visit0.drillPath}
      visitKey={visit0}
      host={host}
    />,
  );

  // Drill org first, then job_family_name (target the table stage so filter chips aren't matched).
  const tableOf = () => container.querySelector('[data-stage="table"]') as HTMLElement;
  await click(button(tableOf(), "产品与技术事业部"));
  const patch1 = patches.at(-1)!;
  const visit1 = apply({
    ...makeTable(patch1.group_by!, patch1.filters, [
      {
        department_name: { value: "工程研发" },
        job_family_name: { value: "软件工程" },
        headcount: { value: 80 },
      },
    ]),
    run_id: "step_1",
  });
  rerender(
    <CrystalBoxCard
      payload={visit1.payload}
      drillPath={visit1.drillPath}
      visitKey={visit1}
      host={host}
    />,
  );

  await click(button(tableOf(), "软件工程"));
  const patch2 = patches.at(-1)!;
  const visit2 = apply({
    ...makeTable(patch2.group_by!, patch2.filters, [
      {
        department_name: { value: "工程研发" },
        job_title: { value: "后端工程师" },
        headcount: { value: 50 },
      },
    ]),
    run_id: "step_2",
  });
  rerender(
    <CrystalBoxCard
      payload={visit2.payload}
      drillPath={visit2.drillPath}
      visitKey={visit2}
      host={host}
    />,
  );

  // Return job first, then org -> original `in` filter is restored verbatim.
  await click(button(container, "返回职族"));
  const back1 = patches.at(-1)!;
  const visit3 = apply({
    ...makeTable(back1.group_by!, back1.filters, [
      {
        department_name: { value: "工程研发" },
        job_family_name: { value: "软件工程" },
        headcount: { value: 80 },
      },
    ]),
    run_id: "step_3",
  });
  rerender(
    <CrystalBoxCard
      payload={visit3.payload}
      drillPath={visit3.drillPath}
      visitKey={visit3}
      host={host}
    />,
  );

  await click(button(container, "返回事业部"));
  expect(patches.at(-1)).toEqual({
    group_by: ["organization_name", "job_family_name"],
    filters: initialFilters,
  });
  cleanup();

  // Pre-existing `dept_set is_null` is preserved when skipping from `region_name` to `org_l1` and returning.
  const regionDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "region_name", title: "大区", scalar: "string" as const, groupable: true },
    { key: "dept_set", title: "部门集", scalar: "string" as const, groupable: true },
    { key: "org_l1", title: "一级部门", scalar: "string" as const, groupable: true },
  ];
  const regionHierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "region_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  const regionDir: KernelOrgDirectoryView = {
    organizations: ["A"],
    departments: [
      {
        department_id: "org_a",
        department_name: "A",
        department_id_path: "/org_a/",
        organization: "A",
        parent_id: null,
        tier_key: "organization",
        represents_org: "A",
      },
      {
        department_id: "region_a",
        department_name: "华东",
        department_id_path: "/org_a/region_a/",
        organization: "A",
        parent_id: "org_a",
        tier_key: "region",
      },
      {
        department_id: "dept_jia",
        department_name: "甲部门",
        department_id_path: "/org_a/region_a/dept_jia/",
        organization: "A",
        parent_id: "region_a",
        tier_key: "org_l1",
      },
    ],
  };
  const makeRegionTable = (
    groupBy: string[],
    filters: CrystalBoxPayload["view_spec"]["filters"],
    rows: CrystalBoxPayload["rows"],
  ) =>
    asTable(
      calledWith(
        {
          ...regroupable,
          view_spec: { ...regroupable.view_spec, group_by: groupBy, filters },
          columns: [
            ...groupBy.map((key) => ({
              key,
              title: regionDims.find((d) => d.key === key)?.title ?? key,
              scalar: "string" as const,
              role: "dimension" as const,
              suppressible: false,
            })),
            regroupable.columns[1]!,
          ],
          rows,
        },
        {
          grouping: { value: groupBy },
          bound_args: {},
        },
      ),
    );
  const preNullPayload = makeRegionTable(
    ["region_name"],
    [{ column: "dept_set", op: "is_null" }],
    [{ region_name: { value: "华东" }, headcount: { value: 30 } }],
  );
  const skipRec = recorder({
    dimensions: regionDims,
    hierarchies: regionHierarchies,
    orgDirectory: regionDir,
  });
  const skipView = render(<CrystalBoxCard payload={preNullPayload} host={skipRec.host} />);
  await click(
    button(skipView.container.querySelector('[data-stage="table"]') as HTMLElement, "华东"),
  );
  const skipPatch = skipRec.patches.at(-1)!;
  expect(skipPatch).toEqual({
    group_by: ["org_l1"],
    filters: [
      { column: "dept_set", op: "is_null" },
      { column: "region_name", op: "eq", value: "华东" },
    ],
  });
  const skipVisit = skipRec.apply({
    ...makeRegionTable(skipPatch.group_by!, skipPatch.filters, [
      { org_l1: { value: "甲部门" }, headcount: { value: 30 } },
    ]),
    run_id: "skip_1",
  });
  skipView.rerender(
    <CrystalBoxCard
      payload={skipVisit.payload}
      drillPath={skipVisit.drillPath}
      visitKey={skipVisit}
      host={skipRec.host}
    />,
  );
  await click(button(skipView.container, "返回大区"));
  expect(skipRec.patches.at(-1)).toEqual({
    group_by: ["region_name"],
    filters: [{ column: "dept_set", op: "is_null" }],
  });
  cleanup();

  // Boolean hierarchy in TableStage renders 是/否 and drills with boolean value.
  const boolDims = [
    { key: "is_lead", title: "是否管理者", scalar: "boolean" as const, groupable: true },
    { key: "job_title", title: "职位名称", scalar: "string" as const, groupable: true },
  ];
  const boolHierarchies: CardHierarchy[] = [
    { id: "lead_job", title: "管理岗体系", levels: ["is_lead", "job_title"] },
  ];
  const boolPayload = asTable(
    calledWith(
      {
        ...regroupable,
        view_spec: { ...regroupable.view_spec, group_by: ["is_lead"] },
        columns: [
          {
            key: "is_lead",
            title: "是否管理者",
            scalar: "boolean",
            role: "dimension",
            suppressible: false,
          },
          regroupable.columns[1]!,
        ],
        rows: [
          { is_lead: { value: true }, headcount: { value: 25 } },
          { is_lead: { value: false }, headcount: { value: 175 } },
        ],
      },
      {
        grouping: { value: ["is_lead"] },
        bound_args: {},
      },
    ),
  );
  const boolRec = recorder({ dimensions: boolDims, hierarchies: boolHierarchies });
  const boolView = render(<CrystalBoxCard payload={boolPayload} host={boolRec.host} />);
  const yesBtn = button(
    boolView.container.querySelector('[data-stage="table"] tbody') as HTMLElement,
    "是",
  );
  expect(yesBtn.title).toBe("下钻查看「是」下级职位名称");
  await click(yesBtn);
  expect(boolRec.patches).toEqual([
    {
      group_by: ["job_title"],
      filters: [{ column: "is_lead", op: "eq", value: true }],
    },
  ]);
});

test("用 CardVisit 重新挂载分析卡保留下钻历史，无损恢复原 in 与 eq 筛选（含双轴）", async () => {
  const dualDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
    { key: "job_family_name", title: "职族", scalar: "string" as const, groupable: true },
    { key: "job_title", title: "职位名称", scalar: "string" as const, groupable: true },
  ];
  const dualHierarchies: CardHierarchy[] = [
    { id: "org", title: "组织架构", levels: ["organization_name", "department_name"] },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  const makeRun = (
    runId: string,
    groupBy: string[],
    filters: CrystalBoxPayload["view_spec"]["filters"],
    rows: CrystalBoxPayload["rows"],
  ): CrystalBoxPayload =>
    asTable(
      calledWith(
        {
          ...regroupable,
          run_id: runId,
          view_spec: { ...regroupable.view_spec, group_by: groupBy, filters },
          columns: [
            ...groupBy.map((key) => ({
              key,
              title: dualDims.find((d) => d.key === key)?.title ?? key,
              scalar: "string" as const,
              role: "dimension" as const,
              suppressible: false,
            })),
            regroupable.columns[1]!,
          ],
          rows,
        },
        {
          grouping: { value: groupBy },
          bound_args: {},
        },
      ),
    );

  const renderVisit = (visit: CardVisit, host: CardHost) => (
    <CrystalBoxCard
      payload={visit.payload}
      drillPath={visit.drillPath}
      visitKey={visit}
      host={host}
    />
  );

  // 1. Studio back/forward with pre-existing `in` filter: visit0 -> visit1 -> back -> forward -> 返回事业部.
  const inFilters: ViewFilter[] = [
    { column: "organization_name", op: "in", values: ["产品与技术事业部", "企业职能中心"] },
  ];
  const inVisit0 = cardVisit(
    makeRun("run_in_0", ["organization_name"], inFilters, [
      { organization_name: { value: "产品与技术事业部" }, headcount: { value: 120 } },
    ]),
  );
  const inRec = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
  const inView = render(renderVisit(inVisit0, inRec.host));
  await click(
    button(
      inView.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  const inPatch1 = inRec.patches.at(-1)!;
  const inVisit1 = inRec.apply(
    makeRun("run_in_1", inPatch1.group_by!, inPatch1.filters, [
      { department_name: { value: "工程研发" }, headcount: { value: 80 } },
    ]),
  );
  inView.rerender(renderVisit(inVisit1, inRec.host));
  // Studio Back to inVisit0, then Studio Forward back to inVisit1.
  inView.rerender(renderVisit(inVisit0, inRec.host));
  inView.rerender(renderVisit(inVisit1, inRec.host));
  await click(button(inView.container, "返回事业部"));
  expect(inRec.patches.at(-1)).toEqual({
    group_by: ["organization_name"],
    filters: inFilters,
  });
  cleanup();

  // 2. Studio back/forward with pre-existing `eq` filter: returning restores `eq`, never widens to all orgs.
  const eqFilters: ViewFilter[] = [
    { column: "organization_name", op: "eq", value: "产品与技术事业部" },
  ];
  const eqVisit0 = cardVisit(
    makeRun("run_eq_0", ["organization_name"], eqFilters, [
      { organization_name: { value: "产品与技术事业部" }, headcount: { value: 120 } },
    ]),
  );
  const eqRec = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
  const eqView = render(renderVisit(eqVisit0, eqRec.host));
  await click(
    button(
      eqView.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  const eqPatch1 = eqRec.patches.at(-1)!;
  const eqVisit1 = eqRec.apply(
    makeRun("run_eq_1", eqPatch1.group_by!, eqPatch1.filters, [
      { department_name: { value: "工程研发" }, headcount: { value: 80 } },
    ]),
  );
  eqView.rerender(renderVisit(eqVisit1, eqRec.host));
  eqView.rerender(renderVisit(eqVisit0, eqRec.host));
  eqView.rerender(renderVisit(eqVisit1, eqRec.host));
  await click(button(eqView.container, "返回事业部"));
  expect(eqRec.patches.at(-1)).toEqual({
    group_by: ["organization_name"],
    filters: eqFilters,
  });
  cleanup();

  // 3. Dual-axis drill and back across analysis card remounts.
  const crossVisit0 = cardVisit(
    makeRun("run_cross_0", ["organization_name", "job_family_name"], inFilters, [
      {
        organization_name: { value: "产品与技术事业部" },
        job_family_name: { value: "软件工程" },
        headcount: { value: 120 },
      },
    ]),
  );
  let crossPatch1: ViewEditPatch | undefined;
  let crossBuildPath1: ((next: CrystalBoxPayload) => readonly DrillHistoryEntry[]) | undefined;
  const firstHost: CardHost = {
    dimensions: dualDims,
    hierarchies: dualHierarchies,
    edit: (patch, _choose, nextDrillPath) => {
      crossPatch1 = patch;
      crossBuildPath1 = nextDrillPath;
    },
  };
  const firstCard = render(renderVisit(crossVisit0, firstHost));
  await click(
    button(
      firstCard.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  firstCard.unmount();

  const crossPayload1 = makeRun("run_cross_1", crossPatch1!.group_by!, crossPatch1!.filters, [
    {
      department_name: { value: "工程研发" },
      job_family_name: { value: "软件工程" },
      headcount: { value: 80 },
    },
  ]);
  const crossVisit1 = cardVisit(crossPayload1, crossBuildPath1?.(crossPayload1) ?? []);
  const studioRec = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
  const studioCard = render(renderVisit(crossVisit1, studioRec.host));
  // Drill second axis (职族 -> 职位名称) in Studio.
  await click(
    button(studioCard.container.querySelector('[data-stage="table"]') as HTMLElement, "软件工程"),
  );
  const crossPatch2 = studioRec.patches.at(-1)!;
  const crossVisit2 = studioRec.apply(
    makeRun("run_cross_2", crossPatch2.group_by!, crossPatch2.filters, [
      {
        department_name: { value: "工程研发" },
        job_title: { value: "后端工程师" },
        headcount: { value: 50 },
      },
    ]),
  );
  studioCard.rerender(renderVisit(crossVisit2, studioRec.host));
  studioCard.rerender(renderVisit(crossVisit1, studioRec.host));
  studioCard.rerender(renderVisit(crossVisit2, studioRec.host));

  await click(button(studioCard.container, "返回职族"));
  const backJobPatch = studioRec.patches.at(-1)!;
  const crossVisit3 = studioRec.apply(
    makeRun("run_cross_3", backJobPatch.group_by!, backJobPatch.filters, [
      {
        department_name: { value: "工程研发" },
        job_family_name: { value: "软件工程" },
        headcount: { value: 80 },
      },
    ]),
  );
  studioCard.rerender(renderVisit(crossVisit3, studioRec.host));

  await click(button(studioCard.container, "返回事业部"));
  expect(studioRec.patches.at(-1)).toEqual({
    group_by: ["organization_name", "job_family_name"],
    filters: inFilters,
  });
  cleanup();

  // 4. Concurrent StrictMode drills hitting the EXACT SAME server-deduplicated `run_id`
  //    (both completion orders, empty-history return vs `in [A, B]` drill, plus independent Card C).
  const makeSortedRun = (
    runId: string,
    groupBy: string[],
    filters: ViewFilter[] | undefined,
    rows: CrystalBoxPayload["rows"],
    sort: NonNullable<CrystalBoxPayload["view_spec"]["sort"]>,
  ): CrystalBoxPayload => {
    const base = makeRun(runId, groupBy, filters, rows);
    return { ...base, view_spec: { ...base.view_spec, sort } };
  };

  for (const aReturnsFirst of [true, false]) {
    const sharedOrgFilter: ViewFilter[] = [
      { column: "organization_name", op: "eq", value: "产品与技术事业部" },
    ];
    const cardA0 = cardVisit(
      makeRun(
        `run_empty_a0_${aReturnsFirst}`,
        ["department_name", "job_title"],
        [...sharedOrgFilter, { column: "job_family_name", op: "eq", value: "软件工程" }],
        [
          {
            department_name: { value: "工程研发" },
            job_title: { value: "后端工程师" },
            headcount: { value: 50 },
          },
        ],
      ),
    );
    const cardB0 = cardVisit(
      makeRun("run_empty_b0", ["organization_name", "job_family_name"], inFilters, [
        {
          organization_name: { value: "产品与技术事业部" },
          job_family_name: { value: "软件工程" },
          headcount: { value: 120 },
        },
      ]),
    );
    const recA = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
    const recB = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
    const viewA = render(<StrictMode>{renderVisit(cardA0, recA.host)}</StrictMode>);
    const viewB = render(<StrictMode>{renderVisit(cardB0, recB.host)}</StrictMode>);

    await click(button(viewA.container, "返回职族"));
    await click(
      button(
        viewB.container.querySelector('[data-stage="table"]') as HTMLElement,
        "产品与技术事业部",
      ),
    );

    // Server deduplication returns the EXACT SAME `run_id` and payload shape for A, B, and independent C.
    const sharedTarget = makeRun(
      "run_dedup_R",
      recB.patches.at(-1)!.group_by!,
      recB.patches.at(-1)!.filters,
      [
        {
          department_name: { value: "工程研发" },
          job_family_name: { value: "软件工程" },
          headcount: { value: 80 },
        },
      ],
    );
    const recC = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
    const viewC = render(
      <StrictMode>{renderVisit(cardVisit(sharedTarget), recC.host)}</StrictMode>,
    );
    await click(button(viewC.container, "返回事业部"));
    expect(recC.patches.at(-1)).toEqual({
      group_by: ["organization_name", "job_family_name"],
      filters: [],
    });

    if (aReturnsFirst) {
      const visitA1 = recA.apply(sharedTarget);
      viewA.rerender(<StrictMode>{renderVisit(visitA1, recA.host)}</StrictMode>);
      const visitB1 = recB.apply(sharedTarget);
      viewB.rerender(<StrictMode>{renderVisit(visitB1, recB.host)}</StrictMode>);
    } else {
      const visitB1 = recB.apply(sharedTarget);
      viewB.rerender(<StrictMode>{renderVisit(visitB1, recB.host)}</StrictMode>);
      const visitA1 = recA.apply(sharedTarget);
      viewA.rerender(<StrictMode>{renderVisit(visitA1, recA.host)}</StrictMode>);
    }

    await click(button(viewA.container, "返回事业部"));
    expect(recA.patches.at(-1)).toEqual({
      group_by: ["organization_name", "job_family_name"],
      filters: [],
    });
    await click(button(viewB.container, "返回事业部"));
    expect(recB.patches.at(-1)).toEqual({
      group_by: ["organization_name", "job_family_name"],
      filters: inFilters,
    });
    cleanup();
  }

  // 5. Top-N ranking conflict: abandoning leaves no drillPath; switching to another visit with the
  //    SAME run_id closes the pending popup; resolving Top-N preserves the drillPath on the next visit.
  let triggerRanking: ((conflict: RankingConflict) => void) | undefined;
  let lastBuildPath: ((next: CrystalBoxPayload) => readonly DrillHistoryEntry[]) | undefined;
  const rankPatches: ViewEditPatch[] = [];
  const rankHost: CardHost = {
    dimensions: dualDims,
    hierarchies: dualHierarchies,
    edit: (patch, choose, nextDrillPath) => {
      rankPatches.push(patch);
      triggerRanking = choose;
      lastBuildPath = nextDrillPath;
    },
  };
  const rankPayload0 = makeRun("run_rank_same", ["organization_name"], inFilters, [
    { organization_name: { value: "产品与技术事业部" }, headcount: { value: 120 } },
  ]);
  const rankVisit0 = cardVisit(rankPayload0);
  const rankView = render(<StrictMode>{renderVisit(rankVisit0, rankHost)}</StrictMode>);
  await click(
    button(
      rankView.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  await act(async () => {
    triggerRanking?.({
      limit: 5,
      removed: ["organization_name"],
      options: [{ key: "headcount", title: "在职人数" }],
    });
  });
  expect(popupOpen("重新选择排名依据")).toBe(true);
  // Switching to another CardVisit sharing the exact same run_id immediately dismisses the popup.
  const otherRankVisit = cardVisit(rankPayload0);
  rankView.rerender(<StrictMode>{renderVisit(otherRankVisit, rankHost)}</StrictMode>);
  expect(popupOpen("重新选择排名依据")).toBe(false);

  // Trigger conflict again, then resolve by picking sort -> resulting CardVisit preserves `inFilters`.
  await click(
    button(
      rankView.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  await act(async () => {
    triggerRanking?.({
      limit: 5,
      removed: ["organization_name"],
      options: [{ key: "headcount", title: "在职人数" }],
    });
  });
  await click(button(popup("重新选择排名依据"), "降序"));
  const resolvedPatch = rankPatches.at(-1)!;
  const resolvedPayload = makeSortedRun(
    "run_rank_resolved",
    resolvedPatch.group_by!,
    resolvedPatch.filters,
    [{ department_name: { value: "工程研发" }, headcount: { value: 80 } }],
    [{ column: "headcount", direction: "desc" }],
  );
  const resolvedVisit = cardVisit(resolvedPayload, lastBuildPath?.(resolvedPayload) ?? []);
  rankView.rerender(<StrictMode>{renderVisit(resolvedVisit, rankHost)}</StrictMode>);
  await click(button(rankView.container, "返回事业部"));
  expect(rankPatches.at(-1)).toEqual({
    group_by: ["organization_name"],
    filters: inFilters,
  });
  cleanup();

  // 6. Non-drill CardControls edit (e.g. changing sort) preserves valid drillPath on the new visit,
  //    while removing the drill filter prunes it cleanly.
  const ctrlRec = recorder({ dimensions: dualDims, hierarchies: dualHierarchies });
  const ctrl0 = cardVisit(
    makeRun("run_ctrl_0", ["organization_name"], inFilters, [
      { organization_name: { value: "产品与技术事业部" }, headcount: { value: 120 } },
    ]),
  );
  const ctrlView = render(<StrictMode>{renderVisit(ctrl0, ctrlRec.host)}</StrictMode>);
  await click(
    button(
      ctrlView.container.querySelector('[data-stage="table"]') as HTMLElement,
      "产品与技术事业部",
    ),
  );
  const ctrlPatch1 = ctrlRec.patches.at(-1)!;
  const ctrl1 = ctrlRec.apply(
    makeRun("run_ctrl_1", ctrlPatch1.group_by!, ctrlPatch1.filters, [
      { department_name: { value: "工程研发" }, headcount: { value: 80 } },
      { department_name: { value: "平台研发" }, headcount: { value: 40 } },
    ]),
  );
  ctrlView.rerender(<StrictMode>{renderVisit(ctrl1, ctrlRec.host)}</StrictMode>);
  const sortMenu = await openPill(ctrlView.container, "排名", "排名与前 N 项");
  await click(button(labelled(sortMenu, "排名依据"), "在职人数"));
  await submit(sortMenu);
  const ctrl2 = ctrlRec.apply(
    makeSortedRun(
      "run_ctrl_2",
      ctrl1.payload.view_spec.group_by!,
      ctrl1.payload.view_spec.filters,
      ctrl1.payload.rows,
      [{ column: "headcount", direction: "desc" }],
    ),
  );
  ctrlView.rerender(<StrictMode>{renderVisit(ctrl2, ctrlRec.host)}</StrictMode>);
  await click(button(ctrlView.container, "返回事业部"));
  expect(ctrlRec.patches.at(-1)).toEqual({
    group_by: ["organization_name"],
    filters: inFilters,
  });
});

test("候选值同步异常和 HTML 错误页只显示中文兜底", async () => {
  for (const listDimensionValues of [
    () => {
      throw new Error("private host failure");
    },
    () => Promise.reject(new Error("<!doctype html>内部错误")),
  ]) {
    const { host } = recorder({ dimensions, listDimensionValues });
    const editor = await filterEditor(host, "部门");
    expect(editor.querySelector('[role="alert"]')?.textContent).toBe("无法读取可选取值");
    cleanup();
  }
});
