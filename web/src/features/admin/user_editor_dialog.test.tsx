import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import type { AccessPack, AdminUser, PrincipalView } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { installHappyDom } from "../../../tests/happy_dom";

const ADMIN_PRINCIPAL: PrincipalView = {
  userId: "u_admin",
  name: "管理员 A",
  email: "admin-a@example.test",
  role: "admin",
  orgScope: { kind: "all" },
  packIds: [],
};

const CORE_PACK: AccessPack = {
  id: "core_hr",
  revision: 1,
  name: "基础人事",
  sources: { employee_snapshot: { columns: ["gender"] } },
  user_count: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const PACK_CREATED_BY_B: AccessPack = {
  id: "pack_from_admin_b",
  revision: 1,
  name: "管理员 B 新建权限包",
  sources: { headcount_plan: { columns: ["planned_headcount"] } },
  user_count: 1,
  created_at: "2026-12-02T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
};

describe("成员开通与授权", () => {
  const adminFnPath = resolve(import.meta.dir, "../../functions/admin.ts");
  let originalAdminExports: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let EditAuthorizationSheet: typeof import("./UserEditorDialog").EditAuthorizationSheet;
  let CreateUserDialog: typeof import("./UserEditorDialog").CreateUserDialog;
  let RevokeCredentialsDialog: typeof import("./UserActionDialogs").RevokeCredentialsDialog;
  let submittedPayloads: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    originalAdminExports = { ...(await import(adminFnPath)) };
    mock.module(adminFnPath, () => ({
      ...originalAdminExports,
      createUserFn: async ({ data }: { data: Record<string, unknown> }) => {
        submittedPayloads.push(data);
        return data;
      },
      revokeUserCredentialsFn: async ({ data }: { data: Record<string, unknown> }) => {
        submittedPayloads.push(data);
        return { ok: true };
      },
      updateUserAuthFn: async ({ data }: { data: Record<string, unknown> }) => {
        submittedPayloads.push(data);
        return {
          role: data.role,
          orgScope: data.orgScope,
          packIds: data.packIds,
          revision: Number(data.revision) + 1,
        };
      },
    }));

    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ CreateUserDialog, EditAuthorizationSheet } = await import("./UserEditorDialog"));
    ({ RevokeCredentialsDialog } = await import("./UserActionDialogs"));
  });

  afterEach(() => {
    rtl.cleanup();
    submittedPayloads = [];
  });

  afterAll(async () => {
    mock.module(adminFnPath, () => originalAdminExports);
    await teardown();
  });

  function renderQuery(node: React.ReactElement) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return rtl.act(async () =>
      rtl.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
    );
  }

  test("邮箱验证码模式开通成员时不显示或提交密码", async () => {
    const { baseElement } = await renderQuery(
      <CreateUserDialog
        open
        passwordRequired={false}
        directory={{
          data: { organizations: [], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onOpenChange={() => {}}
        packs={[]}
      />,
    );
    const view = rtl.within(baseElement);
    expect(view.queryByLabelText(/密码/)).toBeNull();
    rtl.fireEvent.change(view.getByLabelText("姓名"), { target: { value: "陈明" } });
    rtl.fireEvent.change(view.getByLabelText("工作邮箱"), {
      target: { value: "member@example.test" },
    });
    expect(view.getByText("登录邮箱 member@example.test")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "创建成员" }));
    await rtl.waitFor(() => expect(submittedPayloads).toHaveLength(1));
    expect(submittedPayloads[0]).toEqual({
      name: "陈明",
      email: "member@example.test",
      role: "user",
      orgScope: { kind: "scoped" },
      packIds: [],
    });
  });

  test("撤销访问凭据明确提示自动化中断，确认后仅提交该成员 ID", async () => {
    const { baseElement } = await renderQuery(
      <RevokeCredentialsDialog
        currentPrincipal={ADMIN_PRINCIPAL}
        onClose={() => {}}
        user={{
          id: "member",
          revision: 1,
          name: "陈明",
          email: "member@example.test",
          banned: false,
          role: "user",
          orgScope: { kind: "all" },
          packIds: [],
        }}
      />,
    );
    const view = rtl.within(baseElement);
    expect(view.getByText(/自动化任务会中断/)).toBeTruthy();
    expect(submittedPayloads).toHaveLength(0);
    rtl.fireEvent.click(view.getByRole("button", { name: "撤销凭据" }));
    await rtl.waitFor(() => expect(submittedPayloads).toEqual([{ id: "member" }]));
  });

  test("权限抽屉可复制停用成员的完整 ID，不提交授权变更", async () => {
    const id = "targetMember1234567890";
    const { baseElement } = await renderQuery(
      <EditAuthorizationSheet
        currentPrincipal={ADMIN_PRINCIPAL}
        directory={{
          data: { organizations: [], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        packs={[]}
        user={{
          id,
          revision: 1,
          name: "陈明",
          email: "member@example.test",
          banned: true,
          role: "user",
          orgScope: { kind: "all" },
          packIds: [],
        }}
      />,
    );
    const view = rtl.within(baseElement);
    expect(view.getByText(id)).toBeTruthy();
    expect(view.getByText(/member@example.test · 已停用/)).toBeTruthy();
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      await rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("button", { name: "复制成员 ID" }));
      });
      expect(write).toHaveBeenCalledWith(id);
      expect(submittedPayloads).toHaveLength(0);
    } finally {
      write.mockRestore();
    }
  });

  test("历史授权在已选范围和预览中显示名称，保存时仅保留原始编号", async () => {
    const { baseElement } = await renderQuery(
      <EditAuthorizationSheet
        currentPrincipal={ADMIN_PRINCIPAL}
        catalogSources={[]}
        directory={{
          data: { organizations: ["研发中心"], departments: [] },
          departmentLabels: { legacy: "原技术组" },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        packs={[CORE_PACK]}
        user={{
          id: "u_member",
          revision: 1,
          name: "陈明",
          email: "member@example.test",
          banned: false,
          role: "user",
          orgScope: { kind: "scoped", department_ids: ["legacy"] },
          packIds: [CORE_PACK.id],
        }}
      />,
    );
    const view = rtl.within(baseElement);
    expect(view.getByRole("button", { name: "移除部门原技术组" })).toBeTruthy();
    expect(view.getByText("历史范围")).toBeTruthy();
    expect(view.getByText("适用范围为原技术组。")).toBeTruthy();
    rtl.fireEvent.click(view.getByText("研发中心"));
    expect(view.getByText("适用范围为研发中心、原技术组。")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限" }));
    await rtl.waitFor(() => expect(submittedPayloads).toHaveLength(1));
    expect(submittedPayloads[0]).toEqual({
      id: "u_member",
      revision: 1,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["研发中心"], department_ids: ["legacy"] },
      packIds: [CORE_PACK.id],
    });
  });

  test("权限包尚在读取时明示加载状态并保留原有授权", async () => {
    const { baseElement } = await renderQuery(
      <EditAuthorizationSheet
        currentPrincipal={ADMIN_PRINCIPAL}
        directory={{
          data: { organizations: [], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        onRefreshPacks={() => {}}
        packs={[]}
        packsLoaded={false}
        user={{
          id: "u_target",
          revision: 1,
          name: "李华",
          email: "lihua@example.test",
          banned: false,
          role: "user",
          orgScope: { kind: "all" },
          packIds: [CORE_PACK.id],
        }}
      />,
    );
    const view = rtl.within(baseElement);
    expect(await view.findByRole("progressbar", { name: "正在读取数据权限包" })).toBeTruthy();
    expect(view.queryByText(/暂无数据权限包/)).toBeNull();
    expect(view.getByText("已选 1 个权限包，保存时将保留这些选择。")).toBeTruthy();
  });

  test("过期 packs 缓存下仅修改组织范围提交时，原样保留未知 packId 而非静默撤销", async () => {
    const user: AdminUser = {
      id: "u_target",
      revision: 1,
      name: "李华",
      email: "lihua@example.test",
      banned: false,
      role: "user",
      orgScope: { kind: "all" },
      packIds: [PACK_CREATED_BY_B.id],
    };

    const { baseElement } = await renderQuery(
      <EditAuthorizationSheet
        currentPrincipal={ADMIN_PRINCIPAL}
        directory={{
          data: { organizations: ["研发中心"], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        onRefreshPacks={() => {}}
        packs={[CORE_PACK]}
        packsLoaded
        user={user}
      />,
    );
    const view = rtl.within(baseElement);

    // 显式告警未在本地列表中的权限包 ID，并提供勾选与刷新按钮
    expect(await view.findByText("有权限包不在当前列表中")).toBeTruthy();
    const unknownCheckbox = view.getByRole("checkbox", { name: /pack_from_admin_b/ });
    expect(unknownCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(view.getByRole("button", { name: "刷新权限包列表" })).toBeTruthy();

    expect(view.getByRole("button", { name: "保存权限" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    // 仅切换组织范围并提交，未知 packId 必须原样保留
    rtl.fireEvent.click(view.getByRole("radio", { name: "指定组织与部门" }));
    expect(view.getByText("移除组织范围")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "保存权限" }));

    await rtl.waitFor(() => {
      expect(submittedPayloads).toHaveLength(1);
    });
    expect(submittedPayloads[0]).toEqual({
      id: "u_target",
      revision: 1,
      role: "user",
      orgScope: { kind: "scoped" },
      packIds: [PACK_CREATED_BY_B.id],
    });
  });

  test("显式取消勾选未知 packId 时允许移除；点击刷新权限包列表后保留当前草稿并转为常规权限包项", async () => {
    const user: AdminUser = {
      id: "u_target",
      revision: 1,
      name: "李华",
      email: "lihua@example.test",
      banned: false,
      role: "user",
      orgScope: { kind: "all" },
      packIds: [PACK_CREATED_BY_B.id],
    };

    // 1. 显式取消勾选未知 packId 并保存 -> 提交 packIds: []
    const uncheckRender = await renderQuery(
      <EditAuthorizationSheet
        currentPrincipal={ADMIN_PRINCIPAL}
        directory={{
          data: { organizations: ["研发中心"], departments: [] },
          isLoading: false,
          error: null,
          retry: () => {},
        }}
        onClose={() => {}}
        packs={[CORE_PACK]}
        packsLoaded
        user={user}
      />,
    );
    const uncheckView = rtl.within(uncheckRender.baseElement);
    rtl.fireEvent.click(await uncheckView.findByRole("checkbox", { name: /pack_from_admin_b/ }));
    rtl.fireEvent.click(uncheckView.getByRole("button", { name: "保存权限" }));
    await rtl.waitFor(() => {
      expect(submittedPayloads).toHaveLength(1);
    });
    expect(submittedPayloads[0]).toMatchObject({ packIds: [] });
    uncheckRender.unmount();

    // 2. 点击「刷新权限包列表」后加载到新包：警告消失、已修改的 orgScope 不丢失、新包保持勾选
    submittedPayloads = [];
    let refreshes = 0;
    let bumpRevision: (() => void) | undefined;
    function RefreshHarness() {
      const [packs, setPacks] = useState<readonly AccessPack[]>([CORE_PACK]);
      const [target, setTarget] = useState<AdminUser>(user);
      bumpRevision = () =>
        setTarget({
          ...user,
          revision: 2,
          orgScope: { kind: "all" },
          packIds: [CORE_PACK.id],
        });
      return (
        <EditAuthorizationSheet
          currentPrincipal={ADMIN_PRINCIPAL}
          directory={{
            data: { organizations: ["研发中心"], departments: [] },
            isLoading: false,
            error: null,
            retry: () => {},
          }}
          onClose={() => {}}
          onRefreshPacks={() => {
            refreshes += 1;
            setPacks([CORE_PACK, PACK_CREATED_BY_B]);
          }}
          packs={packs}
          packsLoaded
          user={target}
        />
      );
    }

    const refreshRender = await renderQuery(<RefreshHarness />);
    const refreshView = rtl.within(refreshRender.baseElement);
    rtl.fireEvent.click(await refreshView.findByRole("radio", { name: "指定组织与部门" }));
    rtl.fireEvent.click(refreshView.getByRole("button", { name: "刷新权限包列表" }));

    expect(refreshes).toBe(1);
    expect(refreshView.queryByText("有权限包不在当前列表中")).toBeNull();
    expect(
      refreshView
        .getByRole("checkbox", { name: /管理员 B 新建权限包/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      refreshView.getByRole("radio", { name: "指定组织与部门" }).getAttribute("aria-checked"),
    ).toBe("true");

    rtl.fireEvent.click(refreshView.getByText("研发中心"));
    expect(refreshView.getByRole("button", { name: "移除组织研发中心" })).toBeTruthy();
    rtl.fireEvent.click(refreshView.getByRole("radio", { name: "全部组织" }));
    rtl.fireEvent.click(refreshView.getByRole("radio", { name: "指定组织与部门" }));
    expect(refreshView.getByRole("button", { name: "移除组织研发中心" })).toBeTruthy();

    // 3. user.revision 推进后会话按键 remount，重置为最新服务端状态
    await rtl.act(async () => {
      bumpRevision?.();
    });
    expect(refreshView.getByRole("radio", { name: "全部组织" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(
      refreshView.getByRole("checkbox", { name: /基础人事/ }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});
