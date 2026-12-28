import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type {
  AccessPack,
  AccessPackInput,
  AdminCatalogSource,
  AuthorizationGrant,
  LiveGovernanceInfo,
} from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { installHappyDom } from "../../../tests/happy_dom";
import { AppClientError } from "#/lib/errors";
import type { AccessPackCatalogState } from "./access_packs_helpers";

const CATALOG_SOURCES: AdminCatalogSource[] = [
  {
    id: "employee_snapshot",
    title: "员工月度快照",
    role: "entity_state",
    privacy_tier: "governed_business",
    time_grain: "month",
    supports_drilldown: true,
    columns: [
      { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
      {
        name: "employee_id",
        title: "员工编号",
        identity: true,
        scalar: "string",
        pii: false,
        structural: true,
      },
      {
        name: "department_id",
        title: "部门编码",
        scalar: "string",
        pii: false,
        structural: true,
        hidden: true,
      },
      { name: "gender", title: "性别", scalar: "string", pii: false, structural: false },
      { name: "fte", title: "全职当量", scalar: "number", pii: false, structural: false },
      { name: "employee_name", title: "员工姓名", scalar: "string", pii: true, structural: false },
    ],
  },
  {
    id: "employment_survival",
    title: "在职存续流",
    role: "entity_survival",
    privacy_tier: "governed_business",
    time_grain: "month",
    supports_drilldown: false,
    columns: [
      { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
    ],
  },
  {
    id: "headcount_plan",
    title: "编制计划",
    role: "org_aggregate",
    privacy_tier: "governed_business",
    time_grain: "quarter",
    supports_drilldown: false,
    columns: [
      { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
      {
        name: "planned_headcount",
        title: "计划编制",
        scalar: "number",
        pii: false,
        structural: false,
      },
    ],
  },
  {
    id: "q12_survey",
    title: "Q12 匿名敬业度",
    role: "anonymous_survey",
    privacy_tier: "strict_anonymous",
    time_grain: "quarter",
    supports_drilldown: false,
    k_anonymity: 5,
    safe_slice_dimensions: ["wave_month"],
    columns: [
      { name: "wave_month", title: "波次", scalar: "string", pii: false, structural: true },
      { name: "q01_score", title: "Q01 得分", scalar: "number", pii: false, structural: false },
    ],
  },
];

const INITIAL_PACKS: AccessPack[] = [
  {
    id: "pack_core",
    revision: 2,
    name: "基础人事与敬业度",
    description: "日常人事与匿名敬业度分析",
    sources: {
      employee_snapshot: { columns: ["gender", "fte"] },
      q12_survey: { columns: ["q01_score"] },
    },
    user_count: 2,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "pack_drill",
    revision: 3,
    name: "员工实名明细",
    description: "受控实名下钻",
    sources: {
      employee_snapshot: {
        columns: ["gender"],
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
    },
    user_count: 0,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
];

describe("数据权限包管理与成员权限配置组件", () => {
  const adminFnPath = resolve(import.meta.dir, "../../functions/admin.ts");
  let originalAdminExports: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let AccessPacksPanel: typeof import("./AccessPacksPanel").AccessPacksPanel;
  let AccessPackEditorSheet: typeof import("./AccessPackEditorSheet").AccessPackEditorSheet;
  let UserPermissionFieldsMod: typeof import("./UserPermissionFields");
  let shell: typeof import("#/ui/index");

  function level(view: ReturnType<typeof rtl.within>, field: string, name: string) {
    return rtl.within(view.getByRole("radiogroup", { name: field })).getByRole("radio", { name });
  }

  let storedPacks: AccessPack[] = [];
  let createdPayloads: AccessPackInput[] = [];
  let updatedPayloads: Array<{ id: string; patch: Record<string, unknown> }> = [];
  let deletedPayloads: Array<{ id: string; revision: number }> = [];
  let listPacksCalls = 0;
  let governanceLoader: () => Promise<LiveGovernanceInfo>;
  let updateOverride:
    | ((data: { id: string; patch: Record<string, unknown> }) => Promise<AccessPack>)
    | null = null;

  const defaultGovernance = async (): Promise<LiveGovernanceInfo> => ({
    publication_version: "v1",
    published_at: "2026-12-01T00:00:00Z",
    watermarks: {},
    history_vintages: ["v1"],
    catalog_sources: CATALOG_SOURCES,
    catalog_metrics: [],
  });

  beforeAll(async () => {
    originalAdminExports = { ...(await import(adminFnPath)) };
    governanceLoader = defaultGovernance;

    mock.module(adminFnPath, () => ({
      ...originalAdminExports,
      listAccessPacksFn: async () => {
        listPacksCalls += 1;
        return storedPacks;
      },
      getGovernanceInfoFn: () => governanceLoader(),
      createAccessPackFn: async ({ data }: { data: AccessPackInput }): Promise<AccessPack> => {
        createdPayloads.push(data);
        const created: AccessPack = {
          id: `pack_created_${createdPayloads.length}`,
          revision: 1,
          name: data.name,
          ...(data.description !== undefined && { description: data.description }),
          sources: data.sources,
          user_count: 0,
          created_at: "2026-12-02T00:00:00Z",
          updated_at: "2026-12-02T00:00:00Z",
        };
        storedPacks = [...storedPacks, created];
        return created;
      },
      updateAccessPackFn: async ({
        data,
      }: {
        data: { id: string; patch: Record<string, unknown> };
      }): Promise<AccessPack> => {
        updatedPayloads.push(data);
        if (updateOverride) return updateOverride(data);
        const current = storedPacks.find((p) => p.id === data.id)!;
        const updated: AccessPack = {
          ...current,
          revision: current.revision + 1,
          ...(typeof data.patch.name === "string" && { name: data.patch.name }),
          ...(typeof data.patch.description === "string" && {
            description: data.patch.description || undefined,
          }),
          ...(data.patch.sources ? { sources: data.patch.sources as AccessPack["sources"] } : {}),
        };
        storedPacks = storedPacks.map((p) => (p.id === data.id ? updated : p));
        return updated;
      },
      deleteAccessPackFn: async ({ data }: { data: { id: string; revision: number } }) => {
        deletedPayloads.push(data);
        storedPacks = storedPacks.filter((pack) => pack.id !== data.id);
        return { ok: true as const };
      },
    }));

    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ AccessPacksPanel } = await import("./AccessPacksPanel"));
    ({ AccessPackEditorSheet } = await import("./AccessPackEditorSheet"));
    UserPermissionFieldsMod = await import("./UserPermissionFields");
    shell = await import("#/ui/index");
  });

  afterEach(() => {
    rtl.cleanup();
    createdPayloads = [];
    updatedPayloads = [];
    deletedPayloads = [];
    listPacksCalls = 0;
    governanceLoader = defaultGovernance;
    updateOverride = null;
  });

  afterAll(async () => {
    mock.module(adminFnPath, () => originalAdminExports);
    await teardown();
  });

  function HeaderActions() {
    return <header>{shell.useTitlebarActions()}</header>;
  }

  function renderQuery(node: React.ReactElement) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return {
      client,
      ...rtl.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
    };
  }

  test("明细权限筛选与数据表搜索取交集，清空搜索保留筛选", async () => {
    storedPacks = [...INITIAL_PACKS];
    const { baseElement } = renderQuery(
      <shell.ShellChromeProvider>
        <AccessPacksPanel />
      </shell.ShellChromeProvider>,
    );
    const view = rtl.within(baseElement);
    rtl.fireEvent.click(await view.findByRole("combobox", { name: "权限包筛选" }));
    const option = (await view.findAllByRole("option", { name: "含明细" })).find((item) =>
      item.closest("[data-open]"),
    )!;
    rtl.fireEvent.pointerDown(option);
    rtl.fireEvent.click(option);
    expect(view.queryByText("基础人事与敬业度")).toBeNull();
    const search = view.getByRole("searchbox", { name: "搜索数据权限包" });
    rtl.fireEvent.change(search, { target: { value: "q12" } });
    expect(view.getByText("没有匹配的数据权限包")).toBeTruthy();
    rtl.fireEvent.change(search, { target: { value: "" } });
    expect(view.getByText("员工实名明细")).toBeTruthy();
    expect(view.queryByText("基础人事与敬业度")).toBeNull();
  });

  test("权限包编辑器按表展示业务字段档位，批量授权不包含个人标识，删除校验 revision", async () => {
    storedPacks = [...INITIAL_PACKS];
    const { baseElement } = renderQuery(
      <shell.ShellChromeProvider>
        <HeaderActions />
        <AccessPacksPanel />
      </shell.ShellChromeProvider>,
    );
    const view = rtl.within(baseElement);

    await rtl.waitFor(() => {
      expect(view.getByText("基础人事与敬业度")).toBeTruthy();
    });
    expect(view.getByText("2 张表 · 3 个字段")).toBeTruthy();
    expect(view.getByRole("cell", { name: "仅汇总" })).toBeTruthy();
    expect(view.getByText("2 人")).toBeTruthy();
    expect(view.getAllByText("含实名明细").length).toBeGreaterThan(0);

    const search = view.getByRole("searchbox", { name: "搜索数据权限包" });
    expect(view.queryByText("日常人事与匿名敬业度分析")).toBeNull();
    rtl.fireEvent.change(search, { target: { value: "日常人事" } });
    expect(view.getByText("日常人事与匿名敬业度分析")).toBeTruthy();
    rtl.fireEvent.change(search, { target: { value: "q12" } });
    expect(view.queryByRole("button", { name: "员工实名明细" })).toBeNull();
    expect(view.getByRole("button", { name: "基础人事与敬业度" })).toBeTruthy();
    rtl.fireEvent.change(search, { target: { value: "" } });

    rtl.fireEvent.click(view.getByRole("button", { name: "新建权限包" }));
    const nameInput = await view.findByLabelText("名称");
    rtl.fireEvent.change(nameInput, { target: { value: "人事分析包" } });

    expect(view.queryByText("在职存续流")).toBeNull();
    expect(view.queryByText(/强匿名/)).toBeNull();

    rtl.fireEvent.click(view.getByRole("checkbox", { name: /Q12 匿名敬业度/ }));
    expect(view.getByText("强匿名，少于 5 人隐藏")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("checkbox", { name: /编制计划/ }));
    expect(view.queryByRole("radio", { name: "可看明细" })).toBeNull();
    rtl.fireEvent.click(view.getByRole("checkbox", { name: /员工月度快照/ }));
    expect(level(view, "性别", "不可访问").getAttribute("aria-checked")).toBe("true");
    expect(level(view, "月份", "仅汇总").getAttribute("aria-checked")).toBe("true");
    expect(view.queryByRole("radiogroup", { name: "员工编号" })).toBeNull();
    expect(view.queryByText("部门编码")).toBeNull();
    expect(
      rtl
        .within(view.getByRole("radiogroup", { name: "月份" }))
        .queryByRole("radio", { name: "不可访问" }),
    ).toBeNull();
    const idCheckbox = view.getByRole("checkbox", { name: "员工编号" });
    const piiCheckbox = view.getByRole("checkbox", { name: "员工姓名" });
    rtl.fireEvent.click(view.getByRole("button", { name: "全部可看明细" }));
    expect(level(view, "月份", "可看明细").getAttribute("aria-checked")).toBe("true");
    expect(level(view, "性别", "可看明细").getAttribute("aria-checked")).toBe("true");
    expect(level(view, "全职当量", "可看明细").getAttribute("aria-checked")).toBe("true");
    expect(idCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(piiCheckbox.getAttribute("aria-checked")).toBe("false");
    rtl.fireEvent.click(piiCheckbox);
    rtl.fireEvent.click(view.getByRole("button", { name: "全部仅汇总" }));
    expect(level(view, "月份", "仅汇总").getAttribute("aria-checked")).toBe("true");
    expect(view.getByRole("button", { name: "全部仅汇总" }).hasAttribute("disabled")).toBe(true);
    expect(level(view, "全职当量", "仅汇总").getAttribute("aria-checked")).toBe("true");
    rtl.fireEvent.click(view.getAllByRole("button", { name: "重置" })[0]!);
    expect(level(view, "性别", "不可访问").getAttribute("aria-checked")).toBe("true");
    expect(level(view, "月份", "仅汇总").getAttribute("aria-checked")).toBe("true");
    expect(piiCheckbox.getAttribute("aria-checked")).toBe("true");
    rtl.fireEvent.click(level(view, "性别", "仅汇总"));
    expect(view.getByText("3 张表 · 1 张表可查明细")).toBeTruthy();
    expect(piiCheckbox.getAttribute("aria-checked")).toBe("true");
    rtl.fireEvent.click(piiCheckbox);
    expect(view.getByText("3 张表 · 仅汇总")).toBeTruthy();
    rtl.fireEvent.click(idCheckbox);
    rtl.fireEvent.click(level(view, "月份", "可看明细"));
    expect(view.getByText("3 张表 · 1 张表可查明细")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "创建权限包" }));
    await rtl.waitFor(() => {
      expect(createdPayloads).toHaveLength(1);
    });
    expect(createdPayloads[0]).toEqual({
      name: "人事分析包",
      sources: {
        employee_snapshot: {
          columns: ["employee_id", "gender", "period_month"],
          record_columns: ["employee_id", "period_month"],
        },
        headcount_plan: { columns: [] },
        q12_survey: { columns: [] },
      },
    });

    rtl.fireEvent.click(view.getByRole("button", { name: "权限包操作：基础人事与敬业度" }));
    rtl.fireEvent.click(await view.findByRole("menuitem", { name: "删除" }));
    expect(await view.findByText(/当前有 2 名成员绑定了该数据权限包/)).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "删除权限包" }));
    await rtl.waitFor(() => {
      expect(deletedPayloads).toEqual([{ id: "pack_core", revision: 2 }]);
    });
  });

  test("目录 loading/failed 时编辑现有包名称省略 sources、目录就绪时保留草稿、新建包在未就绪时禁提", async () => {
    storedPacks = [...INITIAL_PACKS];
    const pack = INITIAL_PACKS[0]!;

    // 1. loading -> ready 过渡必须保留已输入草稿，不重置表单
    let finishCatalog: (() => void) | undefined;
    function DraftHarness({ initialCatalog }: { initialCatalog: AccessPackCatalogState }) {
      const [catalogState, setCatalogState] = useState<AccessPackCatalogState>(initialCatalog);
      const [open, setOpen] = useState(true);
      finishCatalog = () => setCatalogState({ status: "ready", sources: CATALOG_SOURCES });
      return (
        <AccessPackEditorSheet
          catalogState={catalogState}
          onOpenChange={setOpen}
          open={open}
          pack={pack}
        />
      );
    }

    const loadingRender = renderQuery(<DraftHarness initialCatalog={{ status: "loading" }} />);
    const loadingView = rtl.within(loadingRender.baseElement);
    const nameInput = (await loadingView.findByLabelText("名称")) as HTMLInputElement;
    rtl.fireEvent.change(nameInput, { target: { value: "加载中输入的草稿名称" } });

    rtl.act(() => {
      finishCatalog?.();
    });
    await rtl.waitFor(() => {
      expect(loadingView.getByRole("checkbox", { name: /员工月度快照/ })).toBeTruthy();
    });
    expect(((await loadingView.findByLabelText("名称")) as HTMLInputElement).value).toBe(
      "加载中输入的草稿名称",
    );

    // 未触碰规则直接保存：必须省略 sources，绝不清空原有规则
    rtl.fireEvent.click(loadingView.getByRole("button", { name: "保存权限包" }));
    await rtl.waitFor(() => {
      expect(updatedPayloads).toHaveLength(1);
    });
    expect(updatedPayloads[0]).toEqual({
      id: "pack_core",
      patch: {
        revision: 2,
        name: "加载中输入的草稿名称",
      },
    });
    expect("sources" in updatedPayloads[0]!.patch).toBe(false);
    loadingRender.unmount();

    // 2. 目录加载失败时：现有包仍可仅改说明且不发送 sources；重试按钮可触发
    updatedPayloads = [];
    let retried = 0;
    const failedRender = renderQuery(
      <AccessPackEditorSheet
        catalogState={{
          status: "failed",
          error: new AppClientError({ code: "SERVICE_UNAVAILABLE", message: "目录暂不可用" }, 503),
          retry: () => {
            retried += 1;
          },
        }}
        onOpenChange={() => {}}
        open
        pack={pack}
      />,
    );
    const failedView = rtl.within(failedRender.baseElement);
    expect(await failedView.findByText("目录暂不可用")).toBeTruthy();
    rtl.fireEvent.click(failedView.getByRole("button", { name: "重试" }));
    expect(retried).toBe(1);

    const descInput = failedView.getByLabelText("说明（可选）");
    rtl.fireEvent.change(descInput, { target: { value: "失败状态下更新说明" } });
    rtl.fireEvent.click(failedView.getByRole("button", { name: "保存权限包" }));
    await rtl.waitFor(() => {
      expect(updatedPayloads).toHaveLength(1);
    });
    expect(updatedPayloads[0]).toEqual({
      id: "pack_core",
      patch: {
        revision: 2,
        description: "失败状态下更新说明",
      },
    });
    expect("sources" in updatedPayloads[0]!.patch).toBe(false);
    failedRender.unmount();

    // 3. 新建权限包在目录 loading / failed 时必须禁用提交
    const newLoadingRender = renderQuery(
      <AccessPackEditorSheet
        catalogState={{ status: "loading" }}
        onOpenChange={() => {}}
        open
        pack={null}
      />,
    );
    const createBtn = (await rtl
      .within(newLoadingRender.baseElement)
      .findByRole("button", { name: "创建权限包" })) as HTMLButtonElement;
    expect(createBtn.getAttribute("aria-disabled")).toBe("true");
    newLoadingRender.unmount();
  });

  test("多表权限包先展示授权摘要，收起和展开保留修改，搜索时不批量改动隐藏字段", async () => {
    const source = CATALOG_SOURCES[0]!;
    const extra = Array.from({ length: 14 }, (_, i) => ({
      name: `extra_${i}`,
      title: `字段 ${i}`,
      scalar: "number" as const,
      pii: false,
      structural: false,
    }));
    const { baseElement } = renderQuery(
      <AccessPackEditorSheet
        catalogState={{
          status: "ready",
          sources: [
            { ...source, columns: [...source.columns, ...extra] },
            ...CATALOG_SOURCES.slice(1),
          ],
        }}
        onOpenChange={() => {}}
        open
        pack={INITIAL_PACKS[0]!}
      />,
    );
    const view = rtl.within(baseElement);
    const expand = async () => {
      await rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("button", { name: "展开员工月度快照的字段" }));
      });
    };
    expect(view.queryByRole("radiogroup", { name: "性别" })).toBeNull();
    await expand();
    const search = view.getByRole("searchbox", { name: "搜索员工月度快照的字段" });
    rtl.fireEvent.change(search, { target: { value: "性别" } });
    expect(view.queryByRole("button", { name: "全部可看明细" })).toBeNull();
    expect(view.queryByRole("button", { name: "重置" })).toBeNull();
    rtl.fireEvent.click(level(view, "性别", "不可访问"));
    rtl.fireEvent.click(view.getByRole("button", { name: "收起员工月度快照的字段" }));
    await expand();
    expect(level(view, "性别", "仅汇总").getAttribute("aria-checked")).toBe("false");
    rtl.fireEvent.change(view.getByRole("searchbox"), { target: { value: "" } });
    expect(level(view, "全职当量", "仅汇总").getAttribute("aria-checked")).toBe("true");
  });

  test("含失效规则的现有包：默认展示告警不静默裁剪，改规则前禁提，点击「移除已失效规则」后可提交清理结果", async () => {
    const stalePack: AccessPack = {
      id: "pack_stale",
      revision: 5,
      name: "历史综合包",
      description: "包含已下线规则",
      sources: {
        ghost_source: { columns: ["old_col"] },
        employee_snapshot: { columns: ["gender", "dropped_col"] },
      },
      user_count: 1,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
    storedPacks = [stalePack];

    const { baseElement } = renderQuery(
      <AccessPackEditorSheet
        catalogState={{ status: "ready", sources: CATALOG_SOURCES }}
        onOpenChange={() => {}}
        open
        pack={stalePack}
      />,
    );
    const view = rtl.within(baseElement);

    // 告警展示所有已失效数据表和字段
    expect(await view.findByText("包含已失效的数据表或字段规则")).toBeTruthy();
    expect(view.getByText(/ghost_source/)).toBeTruthy();
    expect(view.getByText(/dropped_col/)).toBeTruthy();

    // 仅修改名称时仍可直接保存，不发送 sources，不静默丢弃规则
    const nameInput = view.getByLabelText("名称");
    rtl.fireEvent.change(nameInput, { target: { value: "历史综合包（仅改名）" } });
    const saveBtn = view.getByRole("button", { name: "保存权限包" }) as HTMLButtonElement;
    expect(saveBtn.getAttribute("aria-disabled")).not.toBe("true");

    // 勾选一条业务字段但尚未移除失效规则：禁止保存规则变更
    rtl.fireEvent.click(level(view, "全职当量", "仅汇总"));
    expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(view.getByText("存在已失效的数据表或字段规则，请先移除后再保存规则修改")).toBeTruthy();

    // 显式点击「移除已失效规则」后告警消失、解锁保存并提交清理后的 sources + revision
    rtl.fireEvent.click(view.getByRole("button", { name: "移除已失效规则" }));
    expect(view.queryByText(/ghost_source/)).toBeNull();
    expect(saveBtn.getAttribute("aria-disabled")).not.toBe("true");

    rtl.fireEvent.click(saveBtn);
    await rtl.waitFor(() => {
      expect(updatedPayloads).toHaveLength(1);
    });
    expect(updatedPayloads[0]).toEqual({
      id: "pack_stale",
      patch: {
        revision: 5,
        name: "历史综合包（仅改名）",
        sources: {
          employee_snapshot: { columns: ["fte", "gender"] },
        },
      },
    });
  });

  test("旧包撤下可见明细后，表头和摘要同时归零，保存时移除隐藏的明细授权", async () => {
    const editing: AccessPack = {
      ...INITIAL_PACKS[1]!,
      sources: {
        employee_snapshot: {
          columns: ["department_id", "gender"],
          drilldown: true,
          drilldown_pii_columns: ["employee_name"],
        },
      },
    };
    storedPacks = [editing];
    const { baseElement } = renderQuery(
      <AccessPackEditorSheet
        open
        onOpenChange={() => {}}
        pack={editing}
        catalogState={{ status: "ready", sources: CATALOG_SOURCES }}
      />,
    );
    const view = rtl.within(baseElement);
    expect(view.getByText(/2 个明细字段/)).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "全部仅汇总" }));
    rtl.fireEvent.click(view.getByRole("checkbox", { name: "员工姓名" }));
    expect(view.queryByText(/个明细字段/)).toBeNull();
    expect(view.getByText("1 张表 · 仅汇总")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限包" }));
    await rtl.waitFor(() => expect(updatedPayloads).toHaveLength(1));
    expect(updatedPayloads[0]).toEqual({
      id: editing.id,
      patch: {
        revision: editing.revision,
        sources: { employee_snapshot: { columns: ["department_id", "fte", "gender"] } },
      },
    });
  });

  test("AccessPacksPanel 编辑现有含下钻权限包时回填实名列并携带 revision，409 冲突时显示错误并刷新列表", async () => {
    storedPacks = [...INITIAL_PACKS];
    const { baseElement } = renderQuery(
      <shell.ShellChromeProvider>
        <HeaderActions />
        <AccessPacksPanel />
      </shell.ShellChromeProvider>,
    );
    const view = rtl.within(baseElement);

    await rtl.waitFor(() => {
      expect(view.getByText("员工实名明细")).toBeTruthy();
    });

    rtl.fireEvent.click(view.getByRole("button", { name: "员工实名明细" }));
    await view.findByRole("radiogroup", { name: "性别" });
    expect(level(view, "性别", "可看明细").getAttribute("aria-checked")).toBe("true");
    expect(view.getByRole("checkbox", { name: "员工姓名" }).getAttribute("aria-checked")).toBe(
      "true",
    );

    // 先模拟 409 乐观锁冲突：展示明确错误且自动刷新权限包列表
    const callsBeforeConflict = listPacksCalls;
    updateOverride = async () => {
      throw new AppClientError(
        { code: "CONFLICT", message: "数据权限包已被其他人修改，请刷新后重试" },
        409,
      );
    };
    rtl.fireEvent.click(level(view, "全职当量", "仅汇总"));
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限包" }));

    expect(await view.findByText("数据权限包已被其他人修改，请刷新后重试")).toBeTruthy();
    await rtl.waitFor(() => {
      expect(listPacksCalls).toBeGreaterThan(callsBeforeConflict);
    });

    // 恢复正常提交并验证携带 revision 且仅传变更字段 + sources
    updatedPayloads = [];
    updateOverride = null;
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限包" }));

    await rtl.waitFor(() => {
      expect(updatedPayloads).toHaveLength(1);
    });
    expect(updatedPayloads[0]).toEqual({
      id: "pack_drill",
      patch: {
        revision: 3,
        sources: {
          employee_snapshot: {
            columns: ["fte", "gender"],
            record_columns: ["gender"],
            drilldown_pii_columns: ["employee_name"],
          },
        },
      },
    });
  });

  test("生效权限预览仅提醒本次已授权且不支持部门范围的数据表", async () => {
    const { AccessFields } = UserPermissionFieldsMod;
    const { baseElement } = renderQuery(
      <AccessFields
        catalogSources={CATALOG_SOURCES.map((source) => ({
          ...source,
          org_scope_level: source.id === "employee_snapshot" ? "department" : "organization",
        }))}
        directory={{
          data: { organizations: ["研发中心"], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        grant={{
          role: "user",
          orgScope: { kind: "scoped", department_ids: ["dev"] },
          packIds: ["pack_core"],
        }}
        onChange={() => {}}
        packs={INITIAL_PACKS}
      />,
    );
    const view = rtl.within(baseElement);
    expect(
      view.getByText("当前仅选择了部门，该成员无法查看「Q12 匿名敬业度」的数据。"),
    ).toBeTruthy();
  });

  test("UserPermissionFields 切换为管理员角色时保留已选数据权限包并展示边界提示", async () => {
    const { AccessFields, RoleSelect } = UserPermissionFieldsMod;

    function Harness() {
      const [grant, setGrant] = useState<AuthorizationGrant>({
        role: "user",
        orgScope: { kind: "all" },
        packIds: ["pack_core"],
      });
      return (
        <div>
          <RoleSelect
            onChange={(role) => setGrant((current) => ({ ...current, role }))}
            role={grant.role}
          />
          <AccessFields
            catalogSources={CATALOG_SOURCES}
            directory={{
              data: { organizations: ["研发中心"], departments: [] },
              isLoading: false,
              error: null,
              retry: () => {},
            }}
            grant={grant}
            onChange={(patch) => setGrant((current) => ({ ...current, ...patch }))}
            packs={INITIAL_PACKS}
          />
        </div>
      );
    }

    const { baseElement } = renderQuery(<Harness />);
    const view = rtl.within(baseElement);

    const drillPack = view.getByRole("checkbox", { name: /员工实名明细/ });
    expect(drillPack.getAttribute("aria-checked")).toBe("false");
    expect(view.queryByText("受控实名下钻")).toBeNull();
    expect(view.getByText("含实名明细")).toBeTruthy();
    expect(view.queryByText("可看明细 · 员工月度快照")).toBeNull();
    expect(view.queryByText("员工月度快照、Q12 匿名敬业度")).toBeNull();
    expect(view.getByText("生效权限预览")).toBeTruthy();
    expect(view.queryByText("月份、性别、全职当量")).toBeNull();
    rtl.fireEvent.click(view.getByRole("button", { name: "员工月度快照" }));
    expect(view.getByText("月份、性别、全职当量")).toBeTruthy();
    rtl.fireEvent.click(drillPack);
    expect(view.getByText("适用范围为全部组织。同一字段取各权限包中最高的权限。")).toBeTruthy();
    expect(view.getByText("月份、全职当量")).toBeTruthy();
    expect(view.getByText("性别、员工姓名")).toBeTruthy();
    expect(view.getByText("实名字段 · 员工姓名")).toBeTruthy();
    rtl.fireEvent.click(drillPack);
    expect(view.queryByText("性别、员工姓名")).toBeNull();
    rtl.fireEvent.click(view.getByRole("button", { name: "「员工实名明细」的说明" }));
    expect(await view.findByText("受控实名下钻")).toBeTruthy();
    const info = rtl.within(view.getByRole("dialog", { name: "「员工实名明细」的说明" }));
    expect(info.getByText("员工月度快照")).toBeTruthy();
    expect(info.getByText("可看明细")).toBeTruthy();
    expect(drillPack.getAttribute("aria-checked")).toBe("false");
    rtl.fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    const coreCheckbox = view.getByRole("checkbox", { name: /基础人事与敬业度/ });
    expect(coreCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(view.queryByText(/管理员仅拥有系统管理与官方指标认证权限/)).toBeNull();

    rtl.fireEvent.click(view.getByRole("combobox"));
    const adminOption = (await view.findAllByRole("option", { name: "管理员" })).find((item) =>
      item.closest("[data-open]"),
    )!;
    rtl.fireEvent.pointerDown(adminOption);
    rtl.fireEvent.click(adminOption);

    expect(
      view.getByRole("checkbox", { name: /基础人事与敬业度/ }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(view.getByRole("checkbox", { name: /员工实名明细/ }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(view.getByText(/管理员仅拥有系统管理与官方指标认证权限/)).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("checkbox", { name: /基础人事与敬业度/ }));
    expect(view.getByText("未选择，无法查看业务数据")).toBeTruthy();
  });
});
