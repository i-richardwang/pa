import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { APIError } from "better-auth";
import { readConfig } from "../src/config.ts";
import { localAdmin, openAuth, resolvePrincipalFromUser } from "../src/core/auth.ts";
import { describeError } from "../src/core/contracts.ts";
import { createFeedbackService } from "../src/core/feedback_service.ts";
import { createPlatformServices } from "../src/core/services.ts";
import { kernelErrors } from "../src/kernel/errors.ts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PlatformError,
  ValidationError,
} from "../src/platform/errors.ts";
import type { Principal } from "../src/platform/principal.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { CATALOG, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const HEADCOUNT = { metrics: ["headcount_by_org"], clock: "2026-10" };

test("user administration validates grants against live kernel governance", () =>
  withKernel(async ({ db, service, dir }) => {
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    });
    const accounts = await openAuth(config);
    try {
      const { users } = createPlatformServices(db, service.governance(), accounts);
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
        role: "analyst",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        sensitiveScopes: ["restricted_perf"],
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

      // `restricted_detail` is grantable to analysts/admins (enabling drilldown) but never viewers.
      await assert.rejects(
        users.create(localAdmin, {
          name: "ViewerDetail",
          email: "viewer-detail@example.com",
          password,
          role: "viewer",
          orgScope: { kind: "scoped", organizations: ["Org A"] },
          sensitiveScopes: ["restricted_detail"],
        }),
        /敏感数据范围无效或当前角色不可授予/,
      );
      const detailAnalyst = await users.create(localAdmin, {
        name: "DetailAnalyst",
        email: "detail-analyst@example.com",
        password,
        role: "analyst",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        sensitiveScopes: ["restricted_detail"],
      });
      assert.deepEqual(detailAnalyst.sensitiveScopes, ["restricted_detail"]);
      const analystPrincipal = resolvePrincipalFromUser(
        db,
        { id: detailAnalyst.id, name: detailAnalyst.name, email: detailAnalyst.email },
        service.governance(),
      );
      const analystRun = await service.runAlgebraicQuery(analystPrincipal, HEADCOUNT);
      assert.equal(analystRun.ok, true);
      if (analystRun.ok) {
        const page = await service.inspectRecords(analystPrincipal, {
          run_id: analystRun.payload.run_id,
          cell_coordinates: { org_name: "Org A" },
        });
        assert.equal(page.total_matched, 6);
      }

      // Without accounts the console reports that user management is unavailable.
      const open = createPlatformServices(db, service.governance());
      await assert.rejects(open.users.list(localAdmin), /当前未启用账号认证模式/);
      await assert.rejects(open.keys.list(localAdmin), /当前未启用账号认证模式/);
    } finally {
      accounts.db.close();
    }
  }));

test("glossary terms link only public kernel members and follow live governance", () =>
  withKernel(async ({ db, service, publish }) => {
    const { terms, feedback } = createPlatformServices(db, service.governance());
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
        /只能关联当前公开的数据源、字段或官方认证指标/,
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

    // A term created from a feedback topic accepts that topic with the term name as the note.
    feedback.submit(viewerB, { ask: "  离职率  口径 " });
    feedback.submit(analystA, { ask: "离职率 口径" });
    terms.create(admin, {
      name: "离职率",
      definition: "期间离职人数",
      feedback_topic_key: "离职率 口径",
    });
    const [accepted] = feedback.listGrouped(admin, { status: "accepted" }).groups;
    assert.deepEqual([accepted?.count, accepted?.note], [2, "离职率"]);

    // Withdrawing a column from the next publication marks the link offline without deleting it.
    const { job_level: _, ...staffColumns } = CATALOG.sources.staff.columns;
    await publish(VINTAGE_2, {
      catalog: {
        sources: { ...CATALOG.sources, staff: { ...CATALOG.sources.staff, columns: staffColumns } },
      },
    });
    await service.ready();
    const live = terms.listActive().find((t) => t.id === term.id);
    assert.deepEqual(live?.member_status, {
      headcount_by_org: "active",
      staff: "active",
      job_level: "offline",
    });
    assert.throws(
      () => terms.update(admin, term.id, { definition: "仍关联已下线字段" }),
      /只能关联当前公开的数据源、字段或官方认证指标/,
    );
  }));

test("feedback normalizes topics, groups callers and resolves open topics only", async () => {
  const db = await openSqlite(":memory:");
  const auth = await openSqlite(":memory:");
  try {
    await migrateDatabase(db);
    auth.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT);
      INSERT INTO "user" VALUES ('admin','Admin','admin@example.org'), ('viewer_b','Viewer','viewer@example.org');`);
    const queries: string[] = [];
    const s = createFeedbackService(db, {
      prepare(sql) {
        queries.push(sql);
        return auth.prepare(sql);
      },
      exec: auth.exec.bind(auth),
      close: auth.close.bind(auth),
    });
    assert.throws(() => s.submit(admin, { ask: "ﬃ".repeat(101) }), ValidationError);
    assert.deepEqual(
      { ...(db.prepare("SELECT count(*) AS n FROM feedback").get() as object) },
      { n: 0 },
    );
    const oldest = s.submit(viewerB, { ask: "Shared topic", detail: "old" });
    const recent = Array.from({ length: 24 }, (_, i) =>
      s.submit(admin, { ask: " shared   topic ", detail: String(i) }),
    );
    s.submit(viewerB, { ask: "Another topic" });
    const { groups, total } = s.listGrouped(admin, { sort: "count" });
    assert.equal(total, 2);
    assert.equal(groups[0]?.count, 25);
    assert.equal(groups[0]?.topic_key, oldest.topic_key);
    assert.deepEqual(
      groups[0]?.entries.map((r) => r.id),
      recent
        .slice(-20)
        .reverse()
        .map((r) => r.id),
    );
    assert.deepEqual(
      groups[0]?.callers.map((p) => p.user_id),
      ["admin", "viewer_b"],
    );
    assert.equal(queries.length, 1);
    assert.match(queries[0] ?? "", /WHERE id IN/);
    assert.throws(() => s.listGrouped(viewerB), ForbiddenError);

    assert.deepEqual(
      s.resolve(admin, "SHARED TOPIC", { status: "rejected", note: "Out of scope" }),
      {
        status: "rejected",
        count: 25,
      },
    );
    assert.throws(() => s.resolve(admin, "shared topic", { status: "accepted" }), NotFoundError);
    const open = s.listGrouped(admin, { status: "open" });
    assert.deepEqual(
      open.groups.map((g) => g.topic_key),
      ["another topic"],
    );
    const page = s.listGrouped(admin, { sort: "status", order: "asc", offset: 1, limit: 1 });
    assert.deepEqual(
      [page.total, page.limit, page.offset, page.groups[0]?.status],
      [2, 1, 1, "rejected"],
    );
  } finally {
    auth.close();
    db.close();
  }
});

test("the kernel audit overview aggregates executions per user and action for admins only", () =>
  withKernel(async ({ service }) => {
    await service.runAlgebraicQuery(admin, HEADCOUNT);
    await service.runAlgebraicQuery(analystA, HEADCOUNT);
    const missing = await service.runAlgebraicQuery(analystA, {
      ...HEADCOUNT,
      metrics: ["missing"],
    });
    assert.equal(missing.ok, false);
    const overview = service.getAuditOverview(admin);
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

    const failures = service.getAuditOverview(admin, { user_id: "analyst_a", outcome: "error" });
    assert.equal(failures.recent_total, 1);
    assert.equal(failures.recent[0]?.outcome, "error");
    assert.equal(service.getAuditOverview(admin, { limit: 1, offset: 1 }).recent.length, 1);
    assert.throws(() => service.getAuditOverview(analystA), /只有管理员可以查看审计用量/);
    assert.throws(() => service.getAuditOverview(admin, { days: 91 }));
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
    ["PASSWORD_TOO_SHORT", "密码过短，请增加密码长度"],
    ["INVALID_NAME_LENGTH", "API 密钥名称长度不符合要求"],
    ["UNKNOWN_REASON", "认证请求参数无效"],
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
      diagnostics: [{ code: "PII_UNAUTHORIZED", message: "超出组织范围", suggestion: "核对权限" }],
    },
  });
  assert.deepEqual(describeError(new PlatformError(503, "未配置模型")), {
    status: 503,
    error: { code: "SERVICE_UNAVAILABLE", message: "未配置模型" },
  });
  assert.deepEqual(describeError(new PlatformError(413, "过大")).error.code, "LIMIT_EXCEEDED");
  assert.deepEqual(describeError(new Error("secret detail")), {
    status: 500,
    error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" },
  });
});
