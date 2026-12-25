import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { APIError } from "better-auth";
import { readConfig } from "../src/config.ts";
import {
  effectiveGrant,
  localAdmin,
  openAuth,
  resolvePrincipalFromUser,
} from "../src/core/auth.ts";
import { describeError } from "../src/core/contracts.ts";
import { createPlatformServices } from "../src/core/services.ts";
import { AuditService } from "../src/kernel/audit_service.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { kernelErrors } from "../src/kernel/errors.ts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PlatformError,
} from "../src/platform/errors.ts";
import type { Principal } from "../src/platform/principal.ts";
import { CATALOG, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const HEADCOUNT = { metrics: ["headcount_by_org"], clock: "2026-10" };

test("stored sensitivity grants are clipped to the roles the live policy allows", () => {
  const governance = (allowed_roles?: ("viewer" | "analyst" | "admin")[]) => ({
    orgDirectory: () => Promise.reject(new Error("unused")),
    governanceSnapshot: () => Promise.reject(new Error("unused")),
    hasPublicMember: () => false,
    sensitiveDomains: () => [
      { id: "restricted_perf", title: "绩效", ...(allowed_roles && { allowed_roles }) },
      { id: "restricted_pay", title: "薪酬" },
    ],
  });
  const stored = (role: string) => ({
    user_id: "u1",
    role,
    org_scope_json: JSON.stringify({ kind: "all" }),
    sensitive_scopes_json: JSON.stringify(["restricted_perf", "restricted_pay", "retired_domain"]),
    allow_drilldown: 0,
  });
  const scopes = (role: string, allowed_roles?: ("viewer" | "analyst" | "admin")[]) =>
    effectiveGrant({ id: "u1" }, governance(allowed_roles), stored(role)).sensitiveScopes;
  assert.deepEqual(scopes("viewer"), ["restricted_perf", "restricted_pay"]);
  assert.deepEqual(scopes("viewer", ["analyst", "admin"]), ["restricted_pay"]);
  assert.deepEqual(scopes("analyst", ["analyst", "admin"]), ["restricted_perf", "restricted_pay"]);
  assert.deepEqual(scopes("analyst", ["admin"]), ["restricted_pay"]);
  assert.deepEqual(scopes("admin", ["analyst"]), ["restricted_perf", "restricted_pay"]);
});

test("user administration validates grants against live kernel governance", () =>
  withKernel(async ({ db, service, dir }) => {
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    });
    const accounts = await openAuth(config);
    try {
      const { users } = createPlatformServices(db, service.catalog.governance(), accounts);
      const password = randomBytes(18).toString("base64url");
      const created = await users.create(localAdmin, {
        name: "Analyst",
        email: "analyst@example.com",
        password,
        role: "analyst",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        sensitiveScopes: ["restricted_perf"],
      });
      assert.deepEqual(created, {
        id: created.id,
        name: "Analyst",
        email: "analyst@example.com",
        banned: false,
        allowDrilldown: false,
        implicit_all_sensitivities: false,
        role: "analyst",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        sensitiveScopes: ["restricted_perf"],
      });
      for (const scope of [{ organizations: ["Unknown"] }, { department_ids: ["D999"] }]) {
        await assert.rejects(
          users.updateAuthorization(localAdmin, created.id, {
            role: "analyst",
            orgScope: { kind: "scoped", ...scope },
            sensitiveScopes: [],
          }),
          (e) => e instanceof PlatformError && e.status === 400 && /未知/.test(e.message),
        );
      }
      const canonical = await users.updateAuthorization(localAdmin, created.id, {
        role: "admin",
        orgScope: { kind: "all" },
        sensitiveScopes: [],
        allowDrilldown: false,
      });
      assert.equal(canonical.implicit_all_sensitivities, true);
      assert.ok(canonical.allowDrilldown);
      assert.deepEqual(canonical.sensitiveScopes, ["restricted_perf"]);
      const store = new KernelStore(db);
      const audit = new AuditService(store, () => new Date(), accounts.db);
      for (const action of ["inspect_records", "query"])
        store.audit({ user_id: created.id, action, outcome: "ok" });
      const entries = audit.getAuditOverview(localAdmin, {
        action: "inspect_records",
        user_id: created.id,
      });
      assert.equal(entries.recent.length, 1);
      assert.equal(entries.recent[0]?.action, "inspect_records");
      assert.equal(entries.recent[0]?.user_name, created.name);
      assert.equal(entries.by_user[0]?.user_email, created.email);
      // The breakdown behind the action filter still offers the member's other actions.
      assert.deepEqual(
        entries.by_action.map((row) => row.action),
        ["inspect_records", "query"],
      );
      await users.updateAuthorization(localAdmin, created.id, {
        role: "analyst",
        orgScope: created.orgScope,
        sensitiveScopes: created.sensitiveScopes,
      });
      // Sensitivity grants must name a domain the live policy declares.
      await assert.rejects(
        users.create(localAdmin, {
          name: "Ghost",
          email: "ghost@example.com",
          password,
          sensitiveScopes: ["restricted_metrics"],
        }),
        /敏感数据范围无效/,
      );
      await assert.rejects(
        users.create(localAdmin, { name: "Again", email: "analyst@example.com", password }),
        ConflictError,
      );
      const viewer = await users.create(localAdmin, {
        name: "Viewer",
        email: "viewer@example.com",
        password,
      });
      assert.equal(viewer.role, "viewer");
      assert.deepEqual(viewer.orgScope, { kind: "scoped" });

      const page = await users.list(localAdmin, {
        search: "EXAMPLE.com",
        sort: "email",
        order: "desc",
        page: 1,
        page_size: 1,
      });
      assert.deepEqual(
        [page.total, page.page, page.page_size, page.users[0]?.email],
        [2, 1, 1, "viewer@example.com"],
      );
      assert.equal((await users.list(localAdmin, { role: "analyst" })).users[0]?.id, created.id);
      assert.deepEqual((await users.list(localAdmin, { page: 3, page_size: 1 })).users, []);
      await assert.rejects(users.list(localAdmin, { page_size: 0 }));
      await assert.rejects(users.list(analystA), ForbiddenError);

      const self: Principal = { ...localAdmin, userId: created.id };
      await assert.rejects(
        users.updateAuthorization(self, created.id, {
          role: "viewer",
          orgScope: { kind: "all" },
          sensitiveScopes: [],
        }),
        /不能降低自己的管理员权限/,
      );
      // `restricted_perf` stays grantable after a role change only while the policy declares it.
      assert.deepEqual(
        await users.updateAuthorization(localAdmin, viewer.id, {
          role: "analyst",
          orgScope: { kind: "scoped", department_ids: ["D11"] },
          sensitiveScopes: ["restricted_perf"],
        }),
        {
          allowDrilldown: false,
          implicit_all_sensitivities: false,
          role: "analyst",
          orgScope: { kind: "scoped", department_ids: ["D11"] },
          sensitiveScopes: ["restricted_perf"],
        },
      );
      await assert.rejects(
        users.updateAuthorization(localAdmin, "missing", {
          role: "viewer",
          orgScope: { kind: "all" },
          sensitiveScopes: [],
        }),
        NotFoundError,
      );
      assert.deepEqual(await users.setBanned(localAdmin, viewer.id, true, "Left"), {
        banned: true,
      });
      assert.equal(
        (await users.list(localAdmin, { sort: "banned", order: "desc" })).users[0]?.id,
        viewer.id,
      );
      await assert.rejects(users.resetPassword(localAdmin, viewer.id, "short"));

      await assert.rejects(
        users.create(localAdmin, {
          name: "ViewerDetail",
          email: "viewer-detail@example.com",
          password,
          role: "viewer",
          orgScope: { kind: "scoped", organizations: ["Org A"] },
          allowDrilldown: true,
        }),
        /实名明细权限/,
      );
      const detailAnalyst = await users.create(localAdmin, {
        name: "DetailAnalyst",
        email: "detail-analyst@example.com",
        password,
        role: "analyst",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        allowDrilldown: true,
      });
      assert.deepEqual(detailAnalyst.sensitiveScopes, []);
      assert.equal(detailAnalyst.allowDrilldown, true);
      const analystPrincipal = resolvePrincipalFromUser(
        db,
        { id: detailAnalyst.id, name: detailAnalyst.name, email: detailAnalyst.email },
        service.catalog.governance(),
      );
      const analystRun = await service.queries.runAlgebraicQuery(analystPrincipal, HEADCOUNT);
      assert.equal(analystRun.ok, true);
      if (analystRun.ok) {
        const page = await service.drilldown.inspectRecords(analystPrincipal, {
          run_id: analystRun.payload.run_id,
          cell_coordinates: { org_name: "Org A" },
        });
        assert.equal(page.total_matched, 6);
      }

      // Without accounts the console reports that user management is unavailable.
      const open = createPlatformServices(db, service.catalog.governance());
      await assert.rejects(open.users.list(localAdmin), /当前未启用账号认证模式/);
      await assert.rejects(open.keys.list(localAdmin), /当前未启用账号认证模式/);
    } finally {
      accounts.db.close();
    }
  }));

test("account and key changes leave audit rows, refused ones included, and never a secret", () =>
  withKernel(async ({ db, service, dir }) => {
    const accounts = await openAuth(
      readConfig({
        PA_AUTH_SECRET: randomBytes(32).toString("hex"),
        PA_SERVER_DATA_DIR: dir,
      }),
    );
    try {
      const governance = service.catalog.governance();
      const { users, keys } = createPlatformServices(db, governance, accounts, service.audit);
      const [password, replacement] = [0, 1].map(() => randomBytes(18).toString("base64url")) as [
        string,
        string,
      ];
      const web = () => ({ channel: "web" }) as const;
      const input = { name: "Member", email: "member@example.com", password };
      const { id } = await users.create(localAdmin, input, web());
      const grant = { role: "analyst", orgScope: { kind: "all" }, sensitiveScopes: [] };
      await users.updateAuthorization(localAdmin, id, grant, web());
      await users.resetPassword(localAdmin, id, replacement, web());
      await users.setBanned(localAdmin, id, true, "Left", web());
      await users.setBanned(localAdmin, id, false, undefined, web());
      const member: Principal = { ...analystA, userId: id };
      const key = await keys.create(member, { name: "CLI" }, web());
      await keys.revoke(member, key.id, web());

      await assert.rejects(users.create(localAdmin, input, web()), ConflictError);
      await assert.rejects(users.create(analystA, input, web()), ForbiddenError);
      await assert.rejects(users.updateAuthorization(analystA, id, grant, web()), ForbiddenError);
      await assert.rejects(users.resetPassword(localAdmin, id, "short", web()));
      await assert.rejects(users.setBanned(localAdmin, "missing", true, "", web()), NotFoundError);
      await assert.rejects(keys.revoke(member, key.id, web()), NotFoundError);

      const rows = db
        .prepare(
          "SELECT user_id, action, channel, target_id, outcome, error_code FROM kernel_audit_log ORDER BY id",
        )
        .all() as Record<string, string | null>[];
      assert.deepEqual(
        rows.map((r) => [r.user_id, r.action, r.target_id, r.error_code]),
        [
          [localAdmin.userId, "user_create", id, null],
          [localAdmin.userId, "user_auth_update", id, null],
          [localAdmin.userId, "user_password_reset", id, null],
          [localAdmin.userId, "user_ban", id, null],
          [localAdmin.userId, "user_unban", id, null],
          [id, "api_key_create", key.id, null],
          [id, "api_key_revoke", key.id, null],
          [localAdmin.userId, "user_create", null, "CONFLICT"],
          [analystA.userId, "user_create", null, "FORBIDDEN"],
          [analystA.userId, "user_auth_update", id, "FORBIDDEN"],
          [localAdmin.userId, "user_password_reset", id, "VALIDATION_ERROR"],
          [localAdmin.userId, "user_ban", "missing", "NOT_FOUND"],
          [id, "api_key_revoke", key.id, "NOT_FOUND"],
        ],
      );
      assert.ok(rows.every((r) => r.channel === "web"));
      assert.ok(rows.every((r) => (r.outcome === "ok") === (r.error_code === null)));
      const trail = JSON.stringify(db.prepare("SELECT * FROM kernel_audit_log").all());
      for (const secret of [password, replacement, key.key]) assert.ok(!trail.includes(secret));
    } finally {
      accounts.db.close();
    }
  }));

test("glossary terms link only public kernel members and follow live governance", () =>
  withKernel(async ({ db, service, publish }) => {
    const { terms } = createPlatformServices(db, service.catalog.governance());
    const term = terms.create(admin, {
      name: "在职人数",
      definition: "月末在职正式员工人数",
      aliases: ["Headcount"],
      members: ["headcount_by_org", "staff", "job_level"],
    });
    assert.deepEqual(term.member_status, {
      headcount_by_org: "active",
      staff: "active",
      job_level: "active",
    });
    // Real-name, restricted and unknown members are never linkable.
    for (const member of ["employee_name", "perf_rating", "unknown_unit"])
      assert.throws(
        () => terms.create(admin, { name: member, definition: "x", members: [member] }),
        /只能关联当前公开的数据源、字段或官方指标/,
      );
    assert.throws(
      () => terms.create(admin, { name: "在职人数", definition: "重复" }),
      ConflictError,
    );
    assert.throws(() => terms.create(analystA, { name: "x", definition: "x" }), ForbiddenError);

    const updated = terms.update(admin, term.id, { context: "按月统计" });
    assert.deepEqual(
      [updated.definition, updated.context, updated.aliases],
      ["月末在职正式员工人数", "按月统计", ["Headcount"]],
    );
    const other = terms.create(admin, { name: "编制", definition: "计划编制" });
    terms.archive(admin, other.id);
    assert.deepEqual(
      terms.listActive().map((t) => t.name),
      ["在职人数"],
    );
    assert.equal(terms.listAdmin(admin).length, 2);
    assert.throws(() => terms.listAdmin(viewerB), ForbiddenError);
    assert.equal(terms.restore(admin, other.id).archived_at, null);
    assert.throws(() => terms.archive(admin, "missing"), NotFoundError);

    // Withdrawing a column from the next publication marks the link offline without deleting it.
    const { job_level: _, ...staffColumns } = CATALOG.sources.staff.columns;
    await publish(VINTAGE_2, {
      catalog: {
        sources: { ...CATALOG.sources, staff: { ...CATALOG.sources.staff, columns: staffColumns } },
      },
    });
    await service.publications.ready();
    const live = terms.listActive().find((t) => t.id === term.id);
    assert.deepEqual(live?.member_status, {
      headcount_by_org: "active",
      staff: "active",
      job_level: "offline",
    });
    assert.throws(
      () => terms.update(admin, term.id, { definition: "仍关联已下线字段" }),
      /只能关联当前公开的数据源、字段或官方指标/,
    );
  }));

test("the kernel audit overview aggregates executions per user and action for admins only", () =>
  withKernel(async ({ service }) => {
    await service.queries.runAlgebraicQuery(admin, HEADCOUNT);
    await service.queries.runAlgebraicQuery(analystA, HEADCOUNT);
    const missing = await service.queries.runAlgebraicQuery(analystA, {
      ...HEADCOUNT,
      metrics: ["missing"],
    });
    assert.equal(missing.ok, false);
    const overview = service.audit.getAuditOverview(admin);
    assert.deepEqual(
      [overview.overview.count, overview.overview.errors, overview.overview.active_users],
      [3, 1, 2],
    );
    assert.deepEqual(overview.by_user.map((u) => [u.user_id, u.count, u.errors]).sort(), [
      ["admin", 1, 0],
      ["analyst_a", 2, 1],
    ]);
    assert.deepEqual(
      overview.by_action.map((a) => [a.action, a.count]),
      [["query", 3]],
    );
    assert.deepEqual(
      overview.error_groups.map((g) => [g.action, g.error_code, g.count]),
      [["query", "REFERENCE_UNKNOWN", 1]],
    );
    assert.equal(overview.recent_total, 3);

    const failures = service.audit.getAuditOverview(admin, {
      user_id: "analyst_a",
      outcome: "error",
    });
    assert.equal(failures.recent_total, 1);
    assert.equal(failures.recent[0]?.outcome, "error");
    assert.equal(service.audit.getAuditOverview(admin, { limit: 1, offset: 1 }).recent.length, 1);
    assert.throws(() => service.audit.getAuditOverview(analystA), /只有管理员可以查看审计用量/);
    assert.throws(() => service.audit.getAuditOverview(admin, { days: 91 }));
  }));

test("describeError maps validation, auth, kernel and platform failures to console errors", () => {
  assert.deepEqual(
    describeError(
      new APIError("BAD_REQUEST", {
        code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
        message: "User already exists",
      }),
    ),
    { status: 409, error: { code: "CONFLICT", message: "该邮箱已被注册，请改用其他邮箱" } },
  );
  for (const [code, message] of [
    ["PASSWORD_TOO_SHORT", "密码太短，请换一个更长的"],
    ["INVALID_NAME_LENGTH", "名称最多 32 个字"],
    ["UNKNOWN_REASON", "请求有误，请刷新后重试"],
  ])
    assert.deepEqual(
      describeError(new APIError("BAD_REQUEST", { code, message: "Invalid request" })),
      { status: 400, error: { code: "VALIDATION_ERROR", message } },
    );
  assert.equal(
    describeError(new APIError("UNAUTHORIZED", { error: "invalid_signature" })).error.message,
    "授权请求签名无效或已过期，请从客户端重新连接",
  );
  assert.equal(
    describeError(new APIError("FORBIDDEN", { message: "Permission denied" })).error.message,
    "当前账号无权执行此操作",
  );

  const forbidden = describeError(
    kernelErrors.forbidden("无权访问", [
      { code: "PII_UNAUTHORIZED", node_id: "", message: "超出组织范围", suggestion: "核对权限" },
    ]),
  );
  assert.deepEqual(forbidden, {
    status: 403,
    error: {
      code: "FORBIDDEN",
      message: "无权访问",
      diagnostics: [
        { code: "PII_UNAUTHORIZED", node_id: "", message: "超出组织范围", suggestion: "核对权限" },
      ],
    },
  });
  assert.deepEqual(describeError(new PlatformError(503, "未配置模型")), {
    status: 503,
    error: { code: "SERVICE_UNAVAILABLE", message: "未配置模型" },
  });
  assert.deepEqual(describeError(new PlatformError(413, "过大")).error.code, "LIMIT_EXCEEDED");
  assert.deepEqual(describeError(AbortSignal.abort().reason), {
    status: 499,
    error: { code: "ABORTED", message: "请求已取消" },
  });
  assert.deepEqual(describeError(new DOMException("timed out", "TimeoutError")), {
    status: 504,
    error: { code: "QUERY_TIMEOUT", message: "请求超时，请稍后重试" },
  });
  assert.deepEqual(describeError(new Error("secret detail")), {
    status: 500,
    error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" },
  });
});
