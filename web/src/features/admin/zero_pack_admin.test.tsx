import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type {
  AdminUser,
  AuditFriction,
  AuditLogEntry,
  BusinessTerm,
  LiveGovernanceInfo,
  PrincipalView,
} from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { groupProtections } from "./governance_format";
import { installHappyDom } from "../../../tests/happy_dom";

const ZERO_PACK_GOVERNANCE: LiveGovernanceInfo = {
  publication_version: "pkg_v4_2026_11_ab12cd",
  published_at: "2026-12-01T08:00:00.000Z",
  watermarks: {},
  history_vintages: ["release", "pkg_v4_2026_11_ab12cd", "pkg_v3_2026_11_12ab34"],
  health: { metrics: 2, views: 1, assertions: 4, quarantined: 0 },
  catalog_sources: [
    {
      id: "employee_snapshot",
      title: "员工月度快照",
      role: "entity_state",
      privacy_tier: "governed_business",
      time_grain: "month",
      supports_drilldown: true,
      columns: [
        { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
        { name: "gender", title: "性别", scalar: "string", pii: false, structural: false },
        {
          name: "employee_name",
          title: "员工姓名",
          scalar: "string",
          pii: true,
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
  ],
  catalog_metrics: [
    { id: "active_headcount", title: "在职人数", domain: "人数", version: "1.0.0" },
    { id: "turnover_rate", title: "离职率", domain: "流失", version: "2.0.0" },
  ],
};

const INITIAL_TERM: BusinessTerm = {
  id: "term_1",
  revision: 4,
  name: "主动离职",
  definition: "员工本人主动提出解除劳动关系",
  context: "不含试用期未通过",
  aliases: ["自愿离职"],
  members: ["active_headcount"],
  member_status: { active_headcount: "active" },
  archived_at: null,
  updated_at: "2026-12-01T00:00:00.000Z",
};

describe("零权限包管理员控制面完全解耦测试", () => {
  const adminFnPath = resolve(import.meta.dir, "../../functions/admin.ts");
  const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
  const boardsFnPath = resolve(import.meta.dir, "../../functions/boards.ts");

  let originalAdminExports: Record<string, unknown>;
  let originalExploreExports: Record<string, unknown>;
  let originalBoardsExports: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");

  let GovernancePanel: typeof import("./GovernancePanel").GovernancePanel;
  let TermEditorDialog: typeof import("./TermEditorDialog").TermEditorDialog;
  let TermsAdminPanel: typeof import("./TermsAdminPanel").TermsAdminPanel;
  let Magpie: typeof import("#/ui/index").Magpie;
  let AuditEntries: typeof import("./AuditEntries").AuditEntries;
  let AuditMissing: typeof import("./AuditMissing").AuditMissing;
  let EditAuthorizationSheet: typeof import("./UserEditorDialog").EditAuthorizationSheet;

  let forbiddenCalls: string[] = [];
  let updatedTerms: Array<{ id: string; patch: Record<string, unknown> }> = [];
  let archivedCalls: Array<{ id: string; archived: boolean; revision: number }> = [];
  let updatedUserAuths: Array<Record<string, unknown>> = [];
  let storedTerms: BusinessTerm[] = [];

  function forbid(name: string) {
    return async () => {
      forbiddenCalls.push(name);
      throw new Error(`管理面板不应调用数据面或额外查询：${name}`);
    };
  }

  beforeAll(async () => {
    originalAdminExports = { ...(await import(adminFnPath)) };
    originalExploreExports = { ...(await import(exploreFnPath)) };
    originalBoardsExports = { ...(await import(boardsFnPath)) };

    mock.module(adminFnPath, () => ({
      ...originalAdminExports,
      getGovernanceInfoFn: async () => ZERO_PACK_GOVERNANCE,
      listTermsFn: async () => storedTerms,
      updateTermFn: async ({
        data,
      }: {
        data: { id: string; patch: Record<string, unknown> };
      }): Promise<BusinessTerm> => {
        updatedTerms.push(data);
        const current = storedTerms.find((t) => t.id === data.id) ?? INITIAL_TERM;
        const updated: BusinessTerm = {
          ...current,
          revision: current.revision + 1,
          ...(typeof data.patch.name === "string" && { name: data.patch.name }),
          ...(typeof data.patch.definition === "string" && { definition: data.patch.definition }),
        };
        storedTerms = storedTerms.map((t) => (t.id === data.id ? updated : t));
        return updated;
      },
      setTermArchivedFn: async ({
        data,
      }: {
        data: { id: string; archived: boolean; revision: number };
      }): Promise<BusinessTerm> => {
        archivedCalls.push(data);
        const current = storedTerms.find((t) => t.id === data.id) ?? INITIAL_TERM;
        const updated: BusinessTerm = {
          ...current,
          revision: data.revision + 1,
          archived_at: data.archived ? "2026-12-02T00:00:00.000Z" : null,
        };
        storedTerms = storedTerms.map((t) => (t.id === data.id ? updated : t));
        return updated;
      },
      updateUserAuthFn: async ({ data }: { data: Record<string, unknown> }) => {
        updatedUserAuths.push(data);
        return {
          role: data.role,
          orgScope: data.orgScope,
          packIds: data.packIds,
          revision: Number(data.revision) + 1,
        };
      },
      listUsersFn: forbid("listUsersFn"),
      listAccessPacksFn: forbid("listAccessPacksFn"),
    }));

    mock.module(exploreFnPath, () => ({
      ...originalExploreExports,
      listSourcesFn: forbid("listSourcesFn"),
      listCertifiedUnitsFn: forbid("listCertifiedUnitsFn"),
      listOfficialViewsFn: forbid("listOfficialViewsFn"),
      listPersonalMetricsFn: forbid("listPersonalMetricsFn"),
      listArtifactsFn: forbid("listArtifactsFn"),
      getOrgDirectoryFn: forbid("getOrgDirectoryFn"),
      listVisibleTermsFn: forbid("listVisibleTermsFn"),
    }));

    mock.module(boardsFnPath, () => ({
      ...originalBoardsExports,
      listBoardsFn: forbid("listBoardsFn"),
    }));

    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ GovernancePanel } = await import("./GovernancePanel"));
    ({ TermEditorDialog } = await import("./TermEditorDialog"));
    ({ TermsAdminPanel } = await import("./TermsAdminPanel"));
    ({ Magpie } = await import("#/ui/index"));
    ({ AuditEntries } = await import("./AuditEntries"));
    ({ AuditMissing } = await import("./AuditMissing"));
    ({ EditAuthorizationSheet } = await import("./UserEditorDialog"));
  });

  afterEach(() => {
    rtl.cleanup();
    forbiddenCalls = [];
    updatedTerms = [];
    archivedCalls = [];
    updatedUserAuths = [];
  });

  afterAll(async () => {
    mock.module(adminFnPath, () => originalAdminExports);
    mock.module(exploreFnPath, () => originalExploreExports);
    mock.module(boardsFnPath, () => originalBoardsExports);
    await teardown();
  });

  function renderQuery(node: React.ReactElement) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return rtl.render(
      <QueryClientProvider client={client}>
        <Magpie.UiScope labels={Magpie.CHINESE}>{node}</Magpie.UiScope>
      </QueryClientProvider>,
    );
  }

  test("TermEditorDialog 与 TermsAdminPanel 仅通过 governanceQueryOptions 加载官方指标与源，并传递 revision", async () => {
    storedTerms = [INITIAL_TERM];
    const { baseElement } = renderQuery(<TermsAdminPanel />);
    const view = rtl.within(baseElement);

    // 列表从 governance.catalog_metrics 解析关联官方指标标题
    await rtl.waitFor(() => {
      expect(view.getByText("主动离职")).toBeTruthy();
      expect(view.getByText("在职人数")).toBeTruthy();
    });

    // 打开编辑器，确认官方指标「离职率」「在职人数」与非实名列来自 governance，且不含实名列
    rtl.fireEvent.click(view.getByRole("button", { name: "主动离职" }));
    expect(await view.findByRole("checkbox", { name: /离职率/ })).toBeTruthy();
    expect(view.getByRole("checkbox", { name: /在职人数/ })).toBeTruthy();
    expect(view.getByRole("checkbox", { name: /性别/ })).toBeTruthy();
    expect(view.queryByRole("checkbox", { name: /员工姓名/ })).toBeNull();

    // 提交编辑必须携带 revision
    rtl.fireEvent.click(view.getByText("离职率"));
    rtl.fireEvent.click(view.getByRole("button", { name: "保存" }));
    await rtl.waitFor(() => {
      expect(updatedTerms).toHaveLength(1);
    });
    expect(updatedTerms[0]).toEqual({
      id: "term_1",
      patch: {
        revision: 4,
        name: "主动离职",
        definition: "员工本人主动提出解除劳动关系",
        context: "不含试用期未通过",
        aliases: ["自愿离职"],
        members: ["active_headcount", "turnover_rate"],
      },
    });

    // 归档传递最新 revision（5）
    await rtl.waitFor(() => {
      expect(view.getByRole("button", { name: "术语操作：主动离职" })).toBeTruthy();
    });
    rtl.fireEvent.click(view.getByRole("button", { name: "术语操作：主动离职" }));
    rtl.fireEvent.click(await view.findByRole("menuitem", { name: "归档" }));
    await rtl.waitFor(() => {
      expect(archivedCalls).toEqual([{ id: "term_1", archived: true, revision: 5 }]);
    });

    expect(forbiddenCalls).toEqual([]);
  });

  test("TermEditorDialog 独立打开新建术语时仅依赖 governance.catalog_metrics 与 catalog_sources", async () => {
    const { baseElement } = renderQuery(<TermEditorDialog onOpenChange={() => {}} open />);
    const view = rtl.within(baseElement);

    expect(await view.findByRole("checkbox", { name: /在职人数/ })).toBeTruthy();
    expect(view.getByRole("checkbox", { name: /离职率/ })).toBeTruthy();
    expect(view.getByRole("checkbox", { name: /员工月度快照.*数据源/ })).toBeTruthy();
    expect(forbiddenCalls).toEqual([]);
  });

  test("EditAuthorizationSheet 保存成员权限时传递 user.revision", async () => {
    const user: AdminUser = {
      id: "u_target",
      revision: 7,
      name: "王明",
      email: "wangming@example.test",
      banned: false,
      role: "user",
      orgScope: { kind: "all" },
      packIds: [],
    };
    const adminPrincipal: PrincipalView = {
      userId: "u_admin",
      name: "系统管理员",
      email: "admin@example.test",
      role: "admin",
      orgScope: { kind: "all" },
      packIds: [],
    };
    const { baseElement } = renderQuery(
      <EditAuthorizationSheet
        catalogSources={ZERO_PACK_GOVERNANCE.catalog_sources}
        currentPrincipal={adminPrincipal}
        directory={{
          data: { organizations: ["研发中心"], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        packs={[]}
        packsLoaded
        user={user}
      />,
    );
    const view = rtl.within(baseElement);
    rtl.fireEvent.click(await view.findByRole("radio", { name: "指定组织与部门" }));
    rtl.fireEvent.click(view.getByText("研发中心"));
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限" }));
    await rtl.waitFor(() => {
      expect(updatedUserAuths).toHaveLength(1);
    });
    expect(updatedUserAuths[0]).toEqual({
      id: "u_target",
      revision: 7,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["研发中心"] },
      packIds: [],
    });
    expect(forbiddenCalls).toEqual([]);
  });

  test("相同保护规则只列一次，人数门槛或拆分限制不同时分开列", () => {
    const [standard, survey] = ZERO_PACK_GOVERNANCE.catalog_sources!;
    const groups = groupProtections([
      standard!,
      survey!,
      { ...survey!, id: "other_survey" },
      { ...survey!, id: "other_threshold", k_anonymity: 10 },
      { ...survey!, id: "other_slices", safe_slice_dimensions: [] },
    ]);
    expect(groups.map((group) => group.sources.map((source) => source.id))).toEqual([
      ["q12_survey", "other_survey"],
      ["other_threshold"],
      ["other_slices"],
    ]);
    expect(groups[0]?.slices).toEqual(["波次"]);
    expect(groupProtections([standard!])).toEqual([]);
  });

  test("GovernancePanel 仅依赖 governanceQueryOptions 渲染粒度、隐私保护与零包水位的破折号", async () => {
    const { baseElement } = renderQuery(<GovernancePanel />);
    const view = rtl.within(baseElement);

    await rtl.waitFor(() => {
      expect(view.getByText("当前发布包含 2 个数据源")).toBeTruthy();
    });
    const releases = view.getAllByRole("button", { name: /^复制版本标识 / });
    expect(releases.map((button) => button.getAttribute("aria-label"))).toEqual(
      ZERO_PACK_GOVERNANCE.history_vintages.map((version) => `复制版本标识 ${version}`),
    );
    expect(view.getByText("当前使用").closest("li")?.textContent).toContain(
      ZERO_PACK_GOVERNANCE.publication_version,
    );
    expect(view.getByText("员工月度快照")).toBeTruthy();
    expect(view.getByText("Q12 匿名敬业度")).toBeTruthy();
    expect(view.getByRole("cell", { name: "按月" })).toBeTruthy();
    expect(view.getByRole("cell", { name: "按季" })).toBeTruthy();
    expect(view.queryByText(/少于 5 人隐藏/)).toBeNull();
    expect(view.queryByText("回归断言")).toBeNull();
    rtl.fireEvent.click(view.getByRole("button", { name: "发布详情" }));
    const release = rtl.within(await view.findByRole("dialog", { name: "当前发布详情" }));
    expect(release.getByText("回归断言")).toBeTruthy();
    expect(release.getByText("4")).toBeTruthy();
    rtl.fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    rtl.fireEvent.click(view.getByRole("button", { name: "保护规则" }));
    const rules = rtl.within(await view.findByRole("dialog", { name: "数据源保护规则" }));
    expect(rules.getByText("强匿名，少于 5 人隐藏")).toBeTruthy();
    expect(rules.getByText("波次")).toBeTruthy();
    expect(rules.queryByText("员工月度快照")).toBeNull();
    expect(view.getAllByText("—")).toHaveLength(2);
    expect(forbiddenCalls).toEqual([]);
  });

  test("AuditEntries 与 AuditMissing 零数据面查询渲染服务端标题，并诚实展示 accessed_sources 的三种形态", async () => {
    const entries: AuditLogEntry[] = [
      {
        id: 1,
        user_id: "u1",
        user_name: "Alice",
        user_email: "alice@example.test",
        action: "query",
        unit_id: "active_headcount",
        unit_title: "在职人数",
        accessed_sources: null,
        suppressed_cell_count: 0,
        row_count: 12,
        outcome: "ok",
        error_code: null,
        duration_ms: 42,
        created_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: 2,
        user_id: "u1",
        user_name: "Alice",
        user_email: "alice@example.test",
        action: "access_pack_delete",
        target_id: "pack_removed",
        target_title: "已删除薪酬包",
        accessed_sources: [],
        suppressed_cell_count: 0,
        row_count: null,
        outcome: "ok",
        error_code: null,
        duration_ms: 15,
        created_at: "2026-12-01T09:50:00.000Z",
      },
      {
        id: 3,
        user_id: "u2",
        user_name: "Bob",
        user_email: "bob@example.test",
        action: "inspect_records",
        unit_id: "turnover_rate",
        unit_title: "离职率",
        accessed_sources: ["employee_snapshot"],
        suppressed_cell_count: 0,
        row_count: 5,
        outcome: "ok",
        error_code: null,
        duration_ms: 88,
        created_at: "2026-12-01T09:40:00.000Z",
      },
    ];

    const entriesRender = renderQuery(
      <AuditEntries
        entries={entries}
        filtered={false}
        offset={0}
        onOffset={() => {}}
        sourceTitles={{ employee_snapshot: "员工月度快照" }}
        total={3}
      />,
    );
    const view = rtl.within(entriesRender.baseElement);

    expect(view.getAllByText("在职人数").length).toBeGreaterThan(0);
    expect(view.getAllByText("已删除薪酬包").length).toBeGreaterThan(0);
    expect(view.getAllByText("离职率").length).toBeGreaterThan(0);

    // 1. accessed_sources: null -> 显示「历史记录未采集」
    rtl.fireEvent.click(view.getByRole("button", { name: "查询分析" }));
    expect(await view.findByText("历史记录未采集")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "关闭" }));

    // 2. accessed_sources: [] -> 不展示「访问数据源」行
    rtl.fireEvent.click(await view.findByRole("button", { name: "删除数据权限包" }));
    await rtl.waitFor(() => {
      expect(view.getByRole("dialog", { name: "删除数据权限包" })).toBeTruthy();
    });
    expect(view.queryByText("历史记录未采集")).toBeNull();
    expect(view.queryByText("访问数据源")).toBeNull();
    rtl.fireEvent.click(view.getByRole("button", { name: "关闭" }));

    // 3. accessed_sources: ["employee_snapshot"] -> 显示映射后的表标题
    rtl.fireEvent.click(await view.findByRole("button", { name: "查看实名明细" }));
    expect(await view.findByText("员工月度快照")).toBeTruthy();
    entriesRender.unmount();

    // AuditMissing 使用服务端 target_title / unit_title，不调用任何查询
    const friction: AuditFriction = {
      unknown_references: [
        {
          action: "board_tile_run",
          channel: "web",
          count: 2,
          last_seen: "2026-12-01T10:00:00.000Z",
          error_code: "NOT_FOUND",
          target: "b_shared",
          target_title: "季度经营看板",
        },
      ],
      empty_queries: [
        {
          action: "query",
          channel: "agent",
          count: 3,
          last_seen: "2026-12-01T10:00:00.000Z",
          unit_id: "active_headcount",
          unit_title: "在职人数",
        },
      ],
      zero_hit_searches: [],
    };
    const missingRender = renderQuery(<AuditMissing days={30} friction={friction} />);
    const missingView = rtl.within(missingRender.baseElement);
    expect(missingView.getByText("季度经营看板")).toBeTruthy();
    expect(missingView.getByText("在职人数")).toBeTruthy();
    missingRender.unmount();

    expect(forbiddenCalls).toEqual([]);
  });
});
