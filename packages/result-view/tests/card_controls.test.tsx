import { afterEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "./_dom.ts";
import {
  type CrystalBoxPayload,
  type DimensionValues,
  MAX_DIMENSION_CANDIDATES,
  type RankingConflict,
  type Scalar,
  type ViewFilter,
} from "@pa/kernel/protocol";
import type { CardHost, ViewEditPatch } from "../src/card_host.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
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

afterEach(cleanup);

const withView = (
  payload: CrystalBoxPayload,
  view: Partial<CrystalBoxPayload["view_spec"]>,
): CrystalBoxPayload => ({ ...payload, view_spec: { ...payload.view_spec, ...view } });

const submit = (scope: ParentNode) =>
  act(() => {
    fireEvent.submit(scope.querySelector("form")!);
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
  await type(labelled(editor, "搜索列"), "不存在");
  expect(editor.textContent).toContain("没有匹配的列");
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

test("多维分组打开浮层即可见各维度的先后；单一分组只以名称标记", async () => {
  const { host } = recorder({ dimensions });
  const badges = (menu: ParentNode) =>
    ["组织", "部门", "岗位序列"].map((title) => {
      const toggle = labelled(menu, `叠加维度 ${title}`);
      return [toggle.getAttribute("aria-pressed"), toggle.textContent];
    });
  const crossed = render(
    <CrystalBoxCard
      payload={calledWith(withView(regroupable, { group_by: ["job_family", "org_name"] }), {
        bound_args: {
          ...regroupable.reading.uses.headcount!.bound_args,
          by: { title: "分组维度", type: "dimensions", value: ["job_family", "org_name"] },
        },
      })}
      host={host}
    />,
  );
  expect(badges(await openPill(crossed.container, "分组", "选择分组维度"))).toEqual([
    ["true", "2"],
    ["false", ""],
    ["true", "1"],
  ]);
  cleanup();
  const single = render(<CrystalBoxCard payload={regroupable} host={host} />);
  expect(badges(await openPill(single.container, "分组", "选择分组维度"))).toEqual([
    ["false", ""],
    ["false", ""],
    ["false", ""],
  ]);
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
  const open = () => openPill(container, "排序", "排序与前 N 项");
  let menu = await open();
  expect(menu.textContent).toContain("相同时再按离职率、组织排序");
  await type(menu.querySelector("input")!, "5");
  await submit(menu);
  menu = await open();
  await click(button(labelled(menu, "排序列"), "离职率"));
  await submit(menu);
  menu = await open();
  await click(button(labelled(menu, "排序列"), "默认顺序"));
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
  const menu = await openPill(container, "排序", "排序与前 N 项");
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
  const menu = await openPill(free.container, "排序", "排序");
  expect(menu.querySelector("input")).toBeNull();
  await click(button(labelled(menu, "排序列"), "在职人数"));
  await submit(menu);
  expect(patches).toEqual([{ sort: [{ column: "headcount", direction: "desc" }], limit: null }]);
  cleanup();

  const limited = render(<CrystalBoxCard payload={withView(trend, { limit: 4 })} host={host} />);
  const lift = await openPill(limited.container, "排序", "排序与前 N 项");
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
        certify: act("certify"),
      }}
    />,
  );
  for (const name of ["添加到看板", "存为视图"])
    expect((button(container, name) as HTMLButtonElement).disabled, name).toBe(true);
  const menu = await openMenu(container, "更多操作");
  for (const name of ["发布为官方指标", "导出 CSV"]) {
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
    bound_args: {
      by: { title: "分组", type: "dimensions", value: groups, required: ["month"] },
    },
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
  rerender(<CrystalBoxCard payload={payload} variant="tile" />);
  const text = labelled(container, "生效条件").textContent;
  expect(text).toBe("在职人数（按组织）· 职级：P5 · 人数对照 · 职级：P6");
  rerender(
    <CrystalBoxCard
      payload={withView(payload, {
        metrics: [
          { unit_id: first.unit_id },
          { unit_id: first.unit_id, as: "other", params: { level: "P6" } },
        ],
      })}
      variant="tile"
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
