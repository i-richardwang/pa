import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "bun:test";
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
import { CATALOG, PACK_IDS, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const HEADCOUNT = { metrics: ["headcount_by_org"], clock: "2026-10" };

test("effectiveGrant maps roles strictly to user/admin and preserves explicit packIds without implicit grants", () => {
  const stored = (role: string) => ({
    user_id: "u1",
    role,
    org_scope_json: JSON.stringify({ kind: "all" }),
  });
  assert.deepEqual(effectiveGrant({ id: "u1" }, stored("user"), ["pack_b", "pack_a", "pack_a"]), {
    role: "user",
    orgScope: { kind: "all" },
    packIds: ["pack_a", "pack_b"],
  });
  assert.deepEqual(effectiveGrant({ id: "u1" }, stored("admin"), []), {
    role: "admin",
    orgScope: { kind: "all" },
    packIds: [],
  });
  // Legacy non-admin role labels collapse cleanly to "user".
  assert.equal(effectiveGrant({ id: "u1" }, stored("analyst"), []).role, "user");
  assert.deepEqual(effectiveGrant({ id: "u1", role: "admin" }, undefined, []), {
    role: "admin",
    orgScope: { kind: "all" },
    packIds: [],
  });
  assert.deepEqual(effectiveGrant({ id: "u1" }, undefined, []), {
    role: "user",
    orgScope: { kind: "scoped" },
    packIds: [],
  });
});

test("user administration validates grants and packIds against live kernel governance", () =>
  withKernel(async ({ db, service, dir }) => {
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    });
    const accounts = await openAuth(config);
    try {
      const { users } = createPlatformServices(db, service.catalog.governance(), accounts);
      await assert.rejects(
        users.create(localAdmin, { name: "No password", email: "first@example.com" }),
        /初始密码/,
      );
      const password = randomBytes(18).toString("base64url");
      const created = await users.create(localAdmin, {
        name: "Analyst",
        email: "analyst@example.com",
        password,
        role: "user",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        packIds: [PACK_IDS.standard, PACK_IDS.perf],
      });
      assert.deepEqual(created, {
        id: created.id,
        revision: 1,
        name: "Analyst",
        email: "analyst@example.com",
        banned: false,
        role: "user",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        packIds: [PACK_IDS.perf, PACK_IDS.standard],
      });
      for (const scope of [{ organizations: ["Unknown"] }, { department_ids: ["D999"] }]) {
        await assert.rejects(
          users.updateAuthorization(localAdmin, created.id, {
            role: "user",
            orgScope: { kind: "scoped", ...scope },
            packIds: [],
            revision: created.revision,
          }),
          (e) => e instanceof PlatformError && e.status === 400 && /未知/.test(e.message),
        );
      }
      // Promoting to admin grants NO implicit packs or drilldown.
      const promoted = await users.updateAuthorization(localAdmin, created.id, {
        role: "admin",
        orgScope: { kind: "all" },
        packIds: [],
        revision: created.revision,
      });
      assert.deepEqual(promoted, {
        role: "admin",
        orgScope: { kind: "all" },
        packIds: [],
        revision: 2,
      });
      const store = new KernelStore(db);
      const audit = new AuditService(store, () => new Date(), service.lifecycle, accounts.db);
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
      const restored = await users.updateAuthorization(localAdmin, created.id, {
        role: "user",
        orgScope: created.orgScope,
        packIds: created.packIds,
        revision: promoted.revision,
      });
      assert.equal(restored.revision, 3);
      // Pack grants must reference existing access packs.
      await assert.rejects(
        users.create(localAdmin, {
          name: "Ghost",
          email: "ghost@example.com",
          password,
          packIds: ["missing_pack"],
        }),
        /未知数据权限包/,
      );
      await assert.rejects(
        users.create(localAdmin, { name: "Again", email: "analyst@example.com", password }),
        ConflictError,
      );
      const member = await users.create(localAdmin, {
        name: "Member",
        email: "viewer@example.com",
        password,
      });
      assert.equal(member.role, "user");
      assert.deepEqual(member.orgScope, { kind: "scoped" });
      assert.deepEqual(member.packIds, []);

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
      assert.equal((await users.list(localAdmin, { role: "user" })).total, 2);
      assert.equal((await users.list(localAdmin, { role: "admin" })).total, 0);
      assert.deepEqual((await users.list(localAdmin, { page: 3, page_size: 1 })).users, []);
      await assert.rejects(users.list(localAdmin, { page_size: 0 }));
      await assert.rejects(users.list(analystA), ForbiddenError);

      const self: Principal = { ...localAdmin, userId: created.id };
      await assert.rejects(
        users.updateAuthorization(self, created.id, {
          role: "user",
          orgScope: { kind: "all" },
          packIds: [],
          revision: restored.revision,
        }),
        /不能降低自己的管理员权限/,
      );
      assert.deepEqual(
        await users.updateAuthorization(localAdmin, member.id, {
          role: "user",
          orgScope: { kind: "scoped", department_ids: ["D11"] },
          packIds: [PACK_IDS.standard, PACK_IDS.perf],
          revision: member.revision,
        }),
        {
          role: "user",
          orgScope: { kind: "scoped", department_ids: ["D11"] },
          packIds: [PACK_IDS.perf, PACK_IDS.standard],
          revision: 2,
        },
      );
      await assert.rejects(
        users.updateAuthorization(localAdmin, "missing", {
          role: "user",
          orgScope: { kind: "all" },
          packIds: [],
          revision: 0,
        }),
        NotFoundError,
      );
      assert.deepEqual(await users.setBanned(localAdmin, member.id, true, "Left"), {
        banned: true,
      });
      assert.equal(
        (await users.list(localAdmin, { sort: "banned", order: "desc" })).users[0]?.id,
        member.id,
      );
      await assert.rejects(users.resetPassword(localAdmin, member.id, "short"));

      const detailAnalyst = await users.create(localAdmin, {
        name: "DetailAnalyst",
        email: "detail-analyst@example.com",
        password,
        role: "user",
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        packIds: [PACK_IDS.standard, PACK_IDS.drilldown],
      });
      assert.deepEqual(detailAnalyst.packIds, [PACK_IDS.drilldown, PACK_IDS.standard]);
      const analystPrincipal = resolvePrincipalFromUser(
        db,
        { id: detailAnalyst.id, name: detailAnalyst.name, email: detailAnalyst.email },
        service.catalog.governance(),
      );
      assert.deepEqual(analystPrincipal.drilldownSources, ["leavers", "staff"]);
      const analystRun = await service.queries.runAlgebraicQuery(analystPrincipal, HEADCOUNT);
      assert.equal(analystRun.ok, true);
      if (analystRun.ok) {
        const page = await service.drilldown.inspectRecords(analystPrincipal, {
          kind: "people",
          run_id: analystRun.payload.run_id,
          measure: "headcount",
          row: 0,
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

test("email members use no password; correcting an address keeps grants, never credentials or a new owner", () =>
  withKernel(async ({ db, service, dir }) => {
    const accounts = await openAuth(
      readConfig({
        PA_AUTH_MODE: "email_otp",
        PA_AUTH_EMAIL_ALLOWED_DOMAINS: "example.com",
        PA_SMTP_HOST: "smtp.example.com",
        PA_SMTP_FROM: "pa@example.com",
        PA_AUTH_SECRET: randomBytes(32).toString("hex"),
        PA_SERVER_DATA_DIR: dir,
      }),
    );
    try {
      const authDb = accounts.db;
      const revoked: string[] = [];
      const { users, keys } = createPlatformServices(
        db,
        service.catalog.governance(),
        accounts,
        service.audit,
        {
          revokeUser: (id) => revoked.push(id),
        },
      );
      const input = {
        name: "Analyst",
        email: " Analyst@example.com ",
        packIds: [PACK_IDS.standard],
      };
      const password = randomBytes(18).toString("base64url");
      await assert.rejects(users.create(localAdmin, { ...input, password }), /无需设置密码/);
      await assert.rejects(
        users.create(localAdmin, { ...input, email: "user@sub.example.com" }),
        PlatformError,
      );
      const original = await users.create(localAdmin, input);
      const { id, email } = original;
      assert.equal(email, "analyst@example.com");
      await assert.rejects(users.resetPassword(localAdmin, id, password), /不支持重置密码/);
      assert.equal(authDb.prepare("SELECT id FROM account WHERE userId=?").all(id).length, 0);

      const { internalAdapter } = await accounts.auth.$context;
      const principal = { ...analystA, userId: id, email };
      const issue = async () => {
        await internalAdapter.createSession(id);
        await keys.create(principal, { name: "Sample" });
        authDb
          .prepare(
            "INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
          )
          .run("consent", "app", id, "[]");
      };
      const assertRevoked = async () => {
        assert.equal((await keys.list(principal)).length, 0);
        assert.equal(authDb.prepare("SELECT id FROM session WHERE userId=?").all(id).length, 0);
        assert.equal(
          authDb.prepare("SELECT id FROM oauthConsent WHERE userId=?").all(id).length,
          0,
        );
      };
      authDb
        .prepare("INSERT INTO oauthClient (id, clientId, redirectUris) VALUES (?, ?, ?)")
        .run("app", "app", "[]");
      await issue();
      await assert.rejects(users.revokeCredentials(analystA, id), ForbiddenError);
      await users.revokeCredentials(localAdmin, id);
      await assertRevoked();
      assert.deepEqual((await users.list(localAdmin)).users, [original]);

      await internalAdapter.updateUser(id, { emailVerified: true });
      await issue();
      const next = "renamed@example.com";
      await assert.rejects(users.correctEmail(analystA, id, email, next), ForbiddenError);
      await assert.rejects(
        users.correctEmail(localAdmin, id, "unknown@example.com", next),
        ConflictError,
      );
      await assert.rejects(
        users.correctEmail(localAdmin, id, email, "new@external.test"),
        PlatformError,
      );
      assert.equal((await keys.list(principal)).length, 1);
      authDb.exec(
        "CREATE TEMP TRIGGER stop_correction BEFORE UPDATE OF email ON user BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      );
      await assert.rejects(users.correctEmail(localAdmin, id, email, next), /interrupted/);
      authDb.exec("DROP TRIGGER stop_correction");
      assert.equal((await keys.list(principal)).length, 1);
      assert.deepEqual((await users.list(localAdmin)).users, [original]);
      assert.deepEqual(revoked, [id]);
      await users.correctEmail(localAdmin, id, email, next);
      await assertRevoked();
      assert.equal((await internalAdapter.findUserById(id))?.emailVerified, false);
      assert.equal(await internalAdapter.findUserByEmail(email), null);
      assert.deepEqual((await users.list(localAdmin)).users, [{ ...original, email: next }]);
      assert.deepEqual(revoked, [id, id]);

      const other = await users.create(localAdmin, input);
      assert.notEqual(other.id, id);
      await assert.rejects(users.correctEmail(localAdmin, id, next, other.email), ConflictError);
      await users.setBanned(localAdmin, id, true);
      const result = await users.correctEmail(localAdmin, id, next, "second@example.com");
      assert.equal(result.banned, true);
      assert.ok((await users.list(localAdmin)).users.find((u) => u.id === id)?.banned);
      const trail = db
        .prepare("SELECT * FROM kernel_audit_log WHERE target_id=? AND outcome='ok' ORDER BY id")
        .all(id) as { action: string }[];
      assert.deepEqual(
        trail.map((r) => r.action),
        [
          "user_create",
          "user_credentials_revoke",
          "user_email_correct",
          "user_ban",
          "user_email_correct",
        ],
      );
      assert.ok(!JSON.stringify(trail).includes("@example.com"));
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
      const { id, revision } = await users.create(localAdmin, input, web());
      const grant = {
        role: "user",
        orgScope: { kind: "all" },
        packIds: [PACK_IDS.standard],
        revision,
      };
      await users.updateAuthorization(localAdmin, id, grant, web());
      await users.resetPassword(localAdmin, id, replacement, web());
      await users.setBanned(localAdmin, id, true, "Left", web());
      await users.setBanned(localAdmin, id, false, undefined, web());
      const member: Principal = { ...analystA, userId: id };
      const signIn = await accounts.auth.api.signInEmail({
        body: { email: input.email, password: replacement },
        returnHeaders: true,
      });
      const headers = new Headers({ cookie: signIn.headers.getSetCookie()[0]!.split(";")[0]! });
      const key = await keys.create(member, { name: "CLI" }, { envelope: web(), headers });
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

test("glossary terms link published non-PII kernel members and crop dynamically per viewer", () =>
  withKernel(async ({ db, service, publish }) => {
    const { terms } = createPlatformServices(db, service.catalog.governance());
    const term = terms.create(admin, {
      name: "在职人数",
      definition: "月末在职正式员工人数",
      aliases: ["Headcount"],
      members: ["headcount_by_org", "staff", "job_level", "perf_rating"],
    });
    assert.deepEqual(term.member_status, {
      headcount_by_org: "active",
      staff: "active",
      job_level: "active",
      perf_rating: "active",
    });
    // Real-name PII and unknown members are never linkable.
    for (const member of ["employee_name", "unknown_unit"])
      assert.throws(
        () => terms.create(admin, { name: member, definition: "x", members: [member] }),
        /只能关联当前已发布的非实名数据源、字段或官方指标/,
      );
    // listVisible crops members per viewer visibility.
    const cropped = terms.listVisible(new Set(["headcount_by_org", "staff", "job_level"]));
    assert.deepEqual(cropped[0]?.members, ["headcount_by_org", "staff", "job_level"]);
    assert.throws(
      () => terms.create(admin, { name: "在职人数", definition: "重复" }),
      ConflictError,
    );
    assert.throws(() => terms.create(analystA, { name: "x", definition: "x" }), ForbiddenError);

    const updated = terms.update(admin, term.id, { context: "按月统计", revision: term.revision });
    assert.deepEqual(
      [updated.definition, updated.context, updated.aliases, updated.revision],
      ["月末在职正式员工人数", "按月统计", ["Headcount"], 2],
    );
    const other = terms.create(admin, { name: "编制", definition: "计划编制" });
    const archivedOther = terms.archive(admin, other.id, { revision: other.revision });
    assert.deepEqual(
      terms.listActive().map((t) => t.name),
      ["在职人数"],
    );
    assert.equal(terms.listAdmin(admin).length, 2);
    assert.throws(() => terms.listAdmin(viewerB), ForbiddenError);
    assert.equal(
      terms.restore(admin, other.id, { revision: archivedOther.revision }).archived_at,
      null,
    );
    assert.throws(() => terms.archive(admin, "missing", { revision: 1 }), NotFoundError);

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
      perf_rating: "active",
    });
    assert.throws(
      () =>
        terms.update(admin, term.id, {
          definition: "仍关联已下线字段",
          revision: updated.revision,
        }),
      /只能关联当前已发布的非实名数据源、字段或官方指标/,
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
