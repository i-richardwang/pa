import { expect, test } from "bun:test";
import type { AuditLogEntry } from "@pa/server/console-protocol";
import {
  auditActionLabel,
  auditChannel,
  auditContext,
  auditCsvRows,
  auditDetail,
  auditError,
  auditMemberOptions,
  auditRuns,
  auditSubject,
  formatAccessedSources,
  formatDuration,
  formatSuccessRate,
  isAboutCatalog,
  missingSubject,
} from "./audit_format";

test("成功率保留一位小数时，不能把少量失败或成功写成全部或没有", () => {
  expect(formatSuccessRate({ count: 0, errors: 0 })).toBe("—");
  expect(formatSuccessRate({ count: 10_000, errors: 1 })).toBe(">99.9%");
  expect(formatSuccessRate({ count: 10_000, errors: 9_999 })).toBe("<0.1%");
  expect(formatSuccessRate({ count: 10_000, errors: 0 })).toBe("100.0%");
  expect(formatSuccessRate({ count: 10_000, errors: 10_000 })).toBe("0.0%");
});

const entry = (extra: Partial<AuditLogEntry>): AuditLogEntry => ({
  id: 1,
  user_id: "u1",
  action: "query",
  accessed_sources: [],
  suppressed_cell_count: 0,
  row_count: 3,
  outcome: "ok",
  error_code: null,
  duration_ms: 12,
  created_at: "2026-12-01T00:00:00.000Z",
  ...extra,
});

test("formatAccessedSources 诚实区分历史未采集、空列表与映射后的数据源标题", () => {
  const sourceTitle = (id: string) => (id === "employee_snapshot" ? "员工月度快照" : id);
  expect(formatAccessedSources(null, sourceTitle)).toBe("历史记录未采集");
  expect(formatAccessedSources([], sourceTitle)).toBe("");
  expect(formatAccessedSources(["employee_snapshot", "unknown_source"], sourceTitle)).toBe(
    "员工月度快照、unknown_source",
  );
});

test("使用记录导出每条一行，动作、来源、访问数据源（含历史未采集）与错误码使用控制台名称", () => {
  const rows = auditCsvRows(
    [
      entry({
        user_name: "Alice",
        user_email: "alice@example.test",
        channel: "agent",
        source: "host_grounding",
        run_id: "r1",
        has_censored_samples: true,
        request: {
          kind: "dimension_values",
          column: "job_level",
          sources: ["headcount"],
          org_scope: [{ kind: "scoped", department_ids: ["d1"] }],
        },
      }),
      entry({
        id: 2,
        action: "inspect_records",
        channel: "web",
        proposal_id: "p1",
        accessed_sources: ["employee_snapshot", "unknown_source"],
        outcome: "error",
        error_code: "ABORTED",
        row_count: null,
        duration_ms: null,
      }),
      entry({
        id: 3,
        action: "query",
        accessed_sources: null,
        row_count: 10,
      }),
    ],
    (sourceId) => (sourceId === "employee_snapshot" ? "员工月度快照" : sourceId),
  );
  expect(rows).toHaveLength(4);
  expect(rows[0]).toHaveLength(19);
  expect(rows[0]![11]).toBe("访问数据源");
  expect(rows[1]).toEqual([
    "2026-12-01T00:00:00.000Z",
    "Alice",
    "alice@example.test",
    "查询分析",
    "AI 助手",
    "提问时自动查询",
    "",
    "r1",
    "",
    "",
    "",
    "",
    0,
    "有",
    3,
    "成功",
    null,
    12,
    '{"kind":"dimension_values","column":"job_level","sources":["headcount"],"org_scope":[{"kind":"scoped","department_ids":["d1"]}]}',
  ]);
  expect(rows[2]!.slice(3)).toEqual([
    "查看实名明细",
    "控制台",
    "经提案确认",
    "p1",
    "",
    "",
    "",
    "",
    "员工月度快照、unknown_source",
    0,
    "",
    null,
    "已取消",
    "ABORTED",
    null,
    "",
  ]);
  expect(rows[3]![11]).toBe("历史记录未采集");
});

test("账号、权限包、密钥、看板视图与导出动作的中文名称各不相同，未登记的动作保留原名", () => {
  const actions = [
    "list_dimension_values",
    "board_tile_run",
    "board_tile_drift",
    "board_tile_upgrade",
    "user_create",
    "user_auth_update",
    "user_password_reset",
    "user_credentials_revoke",
    "user_email_correct",
    "user_ban",
    "user_unban",
    "access_pack_create",
    "access_pack_update",
    "access_pack_delete",
    "api_key_create",
    "api_key_revoke",
    "audit_export",
  ];
  const labels = actions.map(auditActionLabel);
  for (const label of labels) expect(label).toMatch(/\p{Script=Han}/u);
  expect(new Set(labels).size).toBe(actions.length);
  expect(auditActionLabel("access_pack_create")).toBe("新建数据权限包");
  expect(auditActionLabel("access_pack_update")).toBe("更新数据权限包");
  expect(auditActionLabel("access_pack_delete")).toBe("删除数据权限包");
  expect(auditActionLabel("unlisted_action")).toBe("unlisted_action");
});

test("失败原因不露出错误代码", () => {
  expect(auditError("QUERY_TIMEOUT")).toBe("查询超时");
  expect(auditError("ACCESS_UNAUTHORIZED")).toBe("无权访问该数据");
  expect(auditError("SOMETHING_NEW")).toBe("其他错误");
  expect(auditError(null)).toBe("其他错误");
});

test("没找到的内容只留目录里的对象，优先使用服务端解析名称并隐藏内部标识", () => {
  expect(["tool.query", "query", "board_tile_run"].every(isAboutCatalog)).toBe(true);
  expect(["api_key_revoke", "user_ban", "access_pack_delete"].some(isAboutCatalog)).toBe(false);
  expect(missingSubject("query", "active_headcount", "在职人数")).toBe("在职人数");
  expect(missingSubject("query", "人均产出")).toBe("人均产出");
  expect(missingSubject("query", null)).toBe("未指明的内容");
  expect(missingSubject("query", "local_0a1b2c3d")).toBe("临时指标");
  expect(missingSubject("query", "local_0a1b2c3d", "研发离职率")).toBe("研发离职率");
  expect(missingSubject("query", "metric_1f2e")).toBe("未公开或已归档的指标");
  expect(missingSubject("board_tile_run", "0a-1b")).toBe("未公开或已归档的看板");
  expect(missingSubject("artifact_run", "0a-1b")).toBe("未公开或已归档的视图");
});

test("来源只在不是本人直接操作控制台时说明", () => {
  expect(auditContext({ channel: "web" })).toBeNull();
  expect(auditContext({})).toBeNull();
  expect(auditContext({ channel: "mcp" })).toBe("MCP");
  expect(auditContext({ channel: "agent", source: "host_grounding" })).toBe(
    "AI 助手 · 提问时自动查询",
  );
  expect(auditContext({ channel: "web", proposal_id: "p1" })).toBe("经提案确认");
  expect(auditChannel("web")).toBe("控制台");
});

test("对象直接读取服务端解析标题与权限包名称，无权或已删对象不露出标识", () => {
  const asking = (
    refs: (string | { unit_id: string; local?: true })[],
    metric_titles?: Record<string, string>,
  ) =>
    entry({
      metric_titles,
      request: {
        kind: "view",
        view: {
          metrics: refs.map((ref) => (typeof ref === "string" ? { unit_id: ref } : ref)),
        },
      } as unknown as AuditLogEntry["request"],
    });

  expect(
    auditSubject(entry({ action: "board_update", target_id: "b1", target_title: "经营看板" })),
  ).toEqual({
    title: "经营看板",
    known: true,
  });
  expect(auditSubject(asking(["m1", "m2"], { m1: "在职人数", m2: "离职人数" }))?.title).toBe(
    "在职人数、离职人数",
  );
  expect(
    auditSubject(asking(["m1", "m2", "m3"], { m1: "在职人数", m2: "离职人数", m3: "离职率" }))
      ?.title,
  ).toBe("在职人数、离职人数 等 3 项");

  // 已删除的数据权限包从服务端 target_title 或 request.pack_name 读取名称
  expect(
    auditSubject(
      entry({
        action: "access_pack_delete",
        target_id: "pack_deleted",
        target_title: "已删基础包",
      }),
    ),
  ).toEqual({ title: "已删基础包", known: true });
  expect(
    auditSubject(
      entry({
        action: "access_pack_delete",
        target_id: "pack_deleted",
        request: { kind: "access_pack", pack_name: "快照保留包", revision: 2 },
      }),
    ),
  ).toEqual({ title: "快照保留包", known: true });
  expect(auditSubject(entry({ action: "access_pack_delete", target_id: "pack_unknown" }))).toEqual({
    title: "已删除的数据权限包",
    known: false,
  });
  expect(auditSubject(entry({ action: "user_auth_update", target_id: "u_gone" }))).toEqual({
    title: "已注销成员",
    known: false,
  });

  for (const hidden of [
    entry({ action: "board_update", target_id: "b9" }),
    entry({ action: "artifact_run", target_id: "a9" }),
    entry({ unit_id: "secret_metric" }),
    asking(["secret_metric"]),
  ]) {
    const subject = auditSubject(hidden);
    expect(subject?.known).toBe(false);
    expect(subject?.title).not.toMatch(/b9|a9|secret_metric/);
  }
  expect(
    auditSubject(
      asking([{ unit_id: "local_0a1b2c3d", local: true }], { local_0a1b2c3d: "研发离职率" }),
    ),
  ).toEqual({ title: "研发离职率", known: true });
  expect(auditSubject(asking([{ unit_id: "local_0a1b2c3d", local: true }]))).toEqual({
    title: "临时指标",
    known: false,
  });
  expect(auditSubject(entry({ unit_id: "local_0a1b2c3d" }))).toEqual({
    title: "临时指标",
    known: false,
  });
  expect(auditSubject(entry({ action: "audit_export" }))).toBeNull();
});

test("看板里的调用能说出跑的是哪个视图，看不到的不露出标识", () => {
  const tile = entry({
    action: "board_tile_run",
    target_id: "b1",
    target_title: "经营看板",
    unit_id: "v1",
    unit_title: "离职率总览",
  });
  expect(auditSubject(tile)?.title).toBe("经营看板");
  expect(auditDetail(tile)).toBe("离职率总览");
  expect(auditDetail({ ...tile, unit_id: "v9", unit_title: undefined })).toBeNull();
});

test("连续几分钟内读来相同的记录合为一组，成员、对象、结果或来源不同即分开", () => {
  let id = 0;
  const tile = (time: string, patch: Partial<AuditLogEntry> = {}) =>
    entry({
      id: ++id,
      action: "board_tile_run",
      target_id: "b1",
      target_title: "经营看板",
      created_at: `2026-11-20T09:${time}Z`,
      ...patch,
    });
  const runs = auditRuns([
    tile("49:10", { row_count: 3 }),
    tile("49:09", { row_count: 36 }),
    tile("49:08", { outcome: "error", error_code: "ABORTED" }),
    tile("49:07", { user_id: "u2" }),
    tile("49:06", { user_id: "u2", channel: "mcp" }),
    tile("40:00", { user_id: "u2", channel: "mcp" }),
  ]);
  expect(runs.map((run) => run.map((e) => e.id))).toEqual([[1, 2], [3], [4], [5], [6]]);
});

test("成员筛选始终含已选成员，重名时以邮箱区分", () => {
  const alice = { user_id: "u1", user_name: "Alice", user_email: "alice@example.test" };
  const other = { user_id: "u2", user_name: "Alice", user_email: "alice2@example.test" };
  const bob = { user_id: "u3", user_name: "Bob", user_email: "bob@example.test" };
  expect(auditMemberOptions([alice, bob], [alice, bob], undefined)).toEqual([
    { value: "u1", label: "Alice" },
    { value: "u3", label: "Bob" },
  ]);
  expect(auditMemberOptions([alice], [alice, bob], "u3").map((o) => o.label)).toEqual([
    "Alice",
    "Bob",
  ]);
  expect(auditMemberOptions([alice, other], [], undefined).map((o) => o.label)).toEqual([
    "Alice · alice@example.test",
    "Alice · alice2@example.test",
  ]);
});

test("耗时不足一秒用毫秒，否则用秒", () => {
  expect(formatDuration(0)).toBe("0 毫秒");
  expect(formatDuration(999)).toBe("999 毫秒");
  expect(formatDuration(1500)).toBe("1.5 秒");
});
