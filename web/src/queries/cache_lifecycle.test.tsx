import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { BusinessTerm } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { installHappyDom } from "../../tests/happy_dom";
import { queryKeys, queryRoots } from "./keys_factory";

const VALID_ROOTS = new Set<string>([
  queryRoots.admin[0],
  queryRoots.subjectData[0],
  queryRoots.session[0],
  queryRoots.public[0],
]);

/** Every key produced by `queryKeys` (both static tuples and factory invocations). */
function enumerateAllQueryKeys(): Array<{ name: string; key: readonly unknown[] }> {
  return [
    { name: "oauthClient", key: queryKeys.oauthClient("client_1", "sig=abc") },
    { name: "session", key: queryKeys.session },
    { name: "apiKeys", key: queryKeys.apiKeys },
    { name: "recentRuns", key: queryKeys.recentRuns },
    { name: "agentConfig", key: queryKeys.agentConfig },
    { name: "units", key: queryKeys.units },
    { name: "personalMetrics", key: queryKeys.personalMetrics },
    { name: "metric", key: queryKeys.metric("active_headcount", "1.0.0") },
    { name: "certification", key: queryKeys.certification("active_headcount", "1.0.0") },
    { name: "certificationPlan", key: queryKeys.certificationPlan({ metric_id: "m1" }) },
    { name: "officialViews", key: queryKeys.officialViews },
    { name: "workspace", key: queryKeys.workspace },
    { name: "orgDirectory", key: queryKeys.orgDirectory },
    { name: "visibleTerms", key: queryKeys.visibleTerms },
    { name: "artifacts.all", key: queryKeys.artifacts.all },
    { name: "artifacts.list", key: queryKeys.artifacts.list },
    { name: "artifacts.drift", key: queryKeys.artifacts.drift("art_1") },
    { name: "agentSessions.all", key: queryKeys.agentSessions.all },
    { name: "agentSessions.list", key: queryKeys.agentSessions.list },
    { name: "agentSessions.detail", key: queryKeys.agentSessions.detail("sess_1") },
    { name: "shownCards.all", key: queryKeys.shownCards.all },
    { name: "shownCards.detail", key: queryKeys.shownCards.detail("run_1") },
    { name: "boards.all", key: queryKeys.boards.all },
    { name: "boards.lists", key: queryKeys.boards.lists },
    { name: "boards.list", key: queryKeys.boards.list({}) },
    { name: "boards.details", key: queryKeys.boards.details },
    { name: "boards.detail", key: queryKeys.boards.detail("board_1") },
    { name: "boards.tileRuns", key: queryKeys.boards.tileRuns("board_1") },
    { name: "boards.tileRun", key: queryKeys.boards.tileRun({ board_id: "board_1" }) },
    { name: "boards.tileDrift", key: queryKeys.boards.tileDrift("board_1", "tile_1") },
    { name: "users.all", key: queryKeys.users.all },
    { name: "users.list", key: queryKeys.users.list() },
    { name: "accessPacks", key: queryKeys.accessPacks },
    { name: "adminOrgDirectory", key: queryKeys.adminOrgDirectory },
    { name: "governance", key: queryKeys.governance },
    { name: "auditRoot", key: queryKeys.auditRoot },
    { name: "audit", key: queryKeys.audit() },
    { name: "terms", key: queryKeys.terms },
  ];
}

function walkQueryKeyEntries(obj: Record<string, unknown>, prefix = ""): string[] {
  const names: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(value) || typeof value === "function") {
      names.push(full);
    } else if (value && typeof value === "object") {
      names.push(...walkQueryKeyEntries(value as Record<string, unknown>, full));
    }
  }
  return names;
}

describe("4-root query key taxonomy and cache lifecycle", () => {
  const adminFnPath = resolve(import.meta.dir, "../functions/admin.ts");
  let originalAdminExports: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let adminQueries: typeof import("./admin");

  let updateTermImpl: () => Promise<BusinessTerm>;
  let updatePackImpl: () => Promise<unknown>;
  let deletePackImpl: () => Promise<unknown>;
  let updateUserAuthImpl: () => Promise<unknown>;

  beforeAll(async () => {
    originalAdminExports = { ...(await import(adminFnPath)) };
    updateTermImpl = async () => ({
      id: "term_1",
      revision: 2,
      name: "主动离职",
      definition: "员工主动离职",
      context: null,
      aliases: [],
      members: [],
      member_status: {},
      archived_at: null,
      updated_at: "2026-12-01T00:00:00Z",
    });
    updatePackImpl = async () => ({ ok: true });
    deletePackImpl = async () => ({ ok: true });
    updateUserAuthImpl = async () => ({ ok: true });

    mock.module(adminFnPath, () => ({
      ...originalAdminExports,
      updateTermFn: () => updateTermImpl(),
      updateAccessPackFn: () => updatePackImpl(),
      deleteAccessPackFn: () => deletePackImpl(),
      updateUserAuthFn: () => updateUserAuthImpl(),
    }));

    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    adminQueries = await import("./admin");
  });

  afterEach(() => {
    rtl.cleanup();
  });

  afterAll(async () => {
    mock.module(adminFnPath, () => originalAdminExports);
    await teardown();
  });

  test("queryKeys 的每一个键都显式归属于四个生命周期根之一", () => {
    const enumerated = enumerateAllQueryKeys();
    const discovered = walkQueryKeyEntries(queryKeys as unknown as Record<string, unknown>);
    expect(enumerated.map((entry) => entry.name).sort()).toEqual(discovered.sort());

    for (const { name, key } of enumerated) {
      expect(key.length).toBeGreaterThanOrEqual(2);
      expect(VALID_ROOTS.has(String(key[0]))).toBe(true);
      if (name === "oauthClient") expect(key[0]).toBe("public");
      else if (name === "session" || name === "apiKeys") expect(key[0]).toBe("session");
      else if (
        name.startsWith("users.") ||
        name === "accessPacks" ||
        name === "adminOrgDirectory" ||
        name === "governance" ||
        name === "auditRoot" ||
        name === "audit" ||
        name === "terms"
      ) {
        expect(key[0]).toBe("admin");
      } else {
        expect(key[0]).toBe("subject-data");
      }
    }
  });

  test("invalidateAccessDependentQueries 立即清除所有非活跃 subject-data 缓存并刷新活跃视图与管理缓存", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });

    const inactiveSubjectKeys: readonly (readonly unknown[])[] = [
      queryKeys.boards.list({}),
      queryKeys.boards.detail("b1"),
      queryKeys.boards.tileRun({ board_id: "b1" }),
      queryKeys.boards.tileDrift("b1", "t1"),
      queryKeys.artifacts.list,
      queryKeys.artifacts.drift("a1"),
      queryKeys.personalMetrics,
      queryKeys.units,
      queryKeys.metric("active_headcount", "1.0.0"),
      queryKeys.certification("active_headcount", "1.0.0"),
      queryKeys.officialViews,
      queryKeys.orgDirectory,
      queryKeys.visibleTerms,
      queryKeys.agentConfig,
      queryKeys.agentSessions.list,
      queryKeys.agentSessions.detail("s1"),
      queryKeys.shownCards.detail("r1"),
    ];
    for (const key of inactiveSubjectKeys) {
      client.setQueryData(key, { cached: true });
    }

    // 保留在缓存中的非 subject-data 键
    client.setQueryData(queryKeys.oauthClient("c1", "q"), { client_id: "c1" });
    client.setQueryData(queryKeys.session, { authMode: "email_otp", principal: null });
    client.setQueryData(queryKeys.accessPacks, []);
    client.setQueryData(queryKeys.users.list(), { users: [] });
    client.setQueryData(queryKeys.governance, { publication_version: "v1" });
    client.setQueryData(queryKeys.audit({ days: 30 }), { recent: [] });

    // 挂载一个活跃的 subject-data 查询（workspace）验证它被 refetch 而非删除
    let workspaceFetches = 0;
    function ActiveSubjectViewer() {
      useQuery({
        queryKey: queryKeys.workspace,
        queryFn: async () => {
          workspaceFetches += 1;
          return { sources: [] };
        },
        staleTime: Number.POSITIVE_INFINITY,
      });
      return null;
    }

    rtl.render(
      <QueryClientProvider client={client}>
        <ActiveSubjectViewer />
      </QueryClientProvider>,
    );
    await rtl.waitFor(() => {
      expect(workspaceFetches).toBe(1);
    });

    await rtl.act(async () => {
      await adminQueries.invalidateAccessDependentQueries(client);
    });

    // 所有非活跃 subject-data 缓存已被立即清除（不会在 SPA 返回时闪现旧数据）
    for (const key of inactiveSubjectKeys) {
      expect(client.getQueryCache().find({ queryKey: key, exact: true })).toBeUndefined();
    }

    // 活跃 subject-data 查询立即重拉
    expect(workspaceFetches).toBe(2);

    // 受影响的控制面与会话缓存被标记为失效，公开 OAuth 缓存不受影响
    for (const key of [
      queryKeys.session,
      queryKeys.accessPacks,
      queryKeys.users.list(),
      queryKeys.governance,
      queryKeys.audit({ days: 30 }),
    ]) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(client.getQueryState(queryKeys.oauthClient("c1", "q"))?.isInvalidated).toBe(false);
  });

  test("术语变更成功同时失效 admin/terms 与 subject-data/terms/visible；409 冲突时各管理变更刷新对应列表", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    client.setQueryData(queryKeys.terms, []);
    client.setQueryData(queryKeys.visibleTerms, []);
    client.setQueryData(queryKeys.accessPacks, []);
    client.setQueryData(queryKeys.users.list(), { users: [] });

    let runTermUpdate: (() => Promise<unknown>) | undefined;
    let runPackUpdate: (() => Promise<unknown>) | undefined;
    let runPackDelete: (() => Promise<unknown>) | undefined;
    let runUserAuth: (() => Promise<unknown>) | undefined;

    function MutationHarness() {
      const updateTerm = adminQueries.useUpdateTermMutation();
      const updatePack = adminQueries.useUpdateAccessPackMutation();
      const deletePack = adminQueries.useDeleteAccessPackMutation();
      const updateUserAuth = adminQueries.useUpdateUserAuthMutation();

      runTermUpdate = () =>
        updateTerm.mutateAsync({ id: "term_1", patch: { revision: 1, name: "新名" } });
      runPackUpdate = () =>
        updatePack.mutateAsync({ id: "pack_1", patch: { revision: 1, name: "新包名" } });
      runPackDelete = () => deletePack.mutateAsync({ id: "pack_1", revision: 1 });
      runUserAuth = () =>
        updateUserAuth.mutateAsync({
          id: "u1",
          revision: 1,
          role: "user",
          orgScope: { kind: "all" },
          packIds: [],
        });
      return null;
    }

    rtl.render(
      <QueryClientProvider client={client}>
        <MutationHarness />
      </QueryClientProvider>,
    );

    // 1. 术语更新成功同时失效 admin/terms 与 subject-data/terms/visible
    await rtl.act(async () => {
      await runTermUpdate!();
    });
    expect(client.getQueryState(queryKeys.terms)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.visibleTerms)?.isInvalidated).toBe(true);

    // 2. 重置状态并模拟 409 冲突错误：所有带乐观锁的管理变更失败时自动失效对应列表
    client.setQueryData(queryKeys.terms, []);
    client.setQueryData(queryKeys.accessPacks, []);
    client.setQueryData(queryKeys.users.list(), { users: [] });
    const conflict = Object.assign(new Error("已被其他人修改"), { status: 409 });
    updateTermImpl = async () => {
      throw conflict;
    };
    updatePackImpl = async () => {
      throw conflict;
    };
    deletePackImpl = async () => {
      throw conflict;
    };
    updateUserAuthImpl = async () => {
      throw conflict;
    };

    await rtl.act(async () => {
      await runTermUpdate!().catch(() => {});
      await runPackUpdate!().catch(() => {});
      await runUserAuth!().catch(() => {});
    });
    expect(client.getQueryState(queryKeys.terms)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.accessPacks)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.users.list())?.isInvalidated).toBe(true);

    // 删除配置包 409 时同样刷新 accessPacks
    client.setQueryData(queryKeys.accessPacks, []);
    await rtl.act(async () => {
      await runPackDelete!().catch(() => {});
    });
    expect(client.getQueryState(queryKeys.accessPacks)?.isInvalidated).toBe(true);
  });

  test("权限回收时取消在途 subject-data 请求并清空旧 data：在途响应晚到不覆盖缓存，重拉 403 不残留旧数据", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });

    let resolvePreRevoke: ((value: { secret: string }) => void) | undefined;
    let firstAborted = false;
    let attempt = 0;

    function ActiveCardProbe() {
      const query = useQuery({
        queryKey: queryKeys.shownCards.detail("run_revoked"),
        queryFn: async ({ signal }) => {
          attempt += 1;
          if (attempt === 1) {
            signal.addEventListener("abort", () => {
              firstAborted = true;
            });
            // 故意忽略 abort 并在撤销后才返回，验证 cancelQueries 丢弃过时响应
            return await new Promise<{ secret: string }>((resolve) => {
              resolvePreRevoke = resolve;
            });
          }
          throw Object.assign(new Error("无权查看该卡片"), { status: 403 });
        },
      });
      return (
        <div>
          <span data-testid="card-data">{query.data?.secret ?? "none"}</span>
          <span data-testid="card-error">{query.error ? query.error.message : "none"}</span>
        </div>
      );
    }

    const { getByTestId } = rtl.render(
      <QueryClientProvider client={client}>
        <ActiveCardProbe />
      </QueryClientProvider>,
    );

    // 1. 首个在途请求已发出、尚未返回
    await rtl.waitFor(() => {
      expect(attempt).toBe(1);
      expect(resolvePreRevoke).toBeDefined();
    });

    // 2. 权限变更触发 invalidateAccessDependentQueries：取消请求 #1 并重拉请求 #2（返回 403）
    await rtl.act(async () => {
      await adminQueries.invalidateAccessDependentQueries(client);
    });
    expect(firstAborted).toBe(true);
    expect(attempt).toBe(2);
    expect(getByTestId("card-data").textContent).toBe("none");
    expect(getByTestId("card-error").textContent).toBe("无权查看该卡片");

    // 3. 撤销前发出的请求 #1 晚到返回：绝不能回写覆盖已撤销的缓存
    await rtl.act(async () => {
      resolvePreRevoke!({ secret: "pre-revocation-secret" });
      await Promise.resolve();
    });
    expect(client.getQueryData(queryKeys.shownCards.detail("run_revoked"))).toBeUndefined();
    expect(getByTestId("card-data").textContent).toBe("none");
    expect(getByTestId("card-error").textContent).toBe("无权查看该卡片");
  });
});
