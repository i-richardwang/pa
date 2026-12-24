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
  formatDuration,
  isAboutCatalog,
  missingSubject,
} from "./audit_format";

const entry = (extra: Partial<AuditLogEntry>): AuditLogEntry => ({
  id: 1,
  user_id: "u1",
  action: "query",
  sensitivity_tags: [],
  suppressed_cell_count: 0,
  row_count: 3,
  outcome: "ok",
  error_code: null,
  duration_ms: 12,
  created_at: "2026-12-01T00:00:00.000Z",
  ...extra,
});

test("使用记录导出每条一行，动作、来源、敏感域与错误码使用控制台名称", () => {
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
        sensitivity_tags: ["compensation", "unknown_tag"],
        outcome: "error",
        error_code: "ABORTED",
        row_count: null,
        duration_ms: null,
      }),
    ],
    (tag) => (tag === "compensation" ? "薪酬" : tag),
  );
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveLength(19);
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
    "薪酬、unknown_tag",
    0,
    "",
    null,
    "已取消",
    "ABORTED",
    null,
    "",
  ]);
});

test("账号、密钥、看板视图与导出动作的中文名称各不相同，未登记的动作保留原名", () => {
  const actions = [
    "list_dimension_values",
    "board_tile_run",
    "board_tile_drift",
    "board_tile_upgrade",
    "user_create",
    "user_auth_update",
    "user_password_reset",
    "user_ban",
    "user_unban",
    "api_key_create",
    "api_key_revoke",
    "audit_export",
  ];
  const labels = actions.map(auditActionLabel);
  for (const label of labels) expect(label).toMatch(/\p{Script=Han}/u);
  expect(new Set(labels).size).toBe(actions.length);
  expect(auditActionLabel("unlisted_action")).toBe("unlisted_action");
});

test("失败原因不露出错误代码", () => {
  expect(auditError("QUERY_TIMEOUT")).toBe("查询超时");
  expect(auditError("SOMETHING_NEW")).toBe("其他错误");
  expect(auditError(null)).toBe("其他错误");
});

test("没找到的内容只留目录里的对象，控制台自己发放的标识换成人话", () => {
  expect(["tool.query", "query", "board_tile_run"].every(isAboutCatalog)).toBe(true);
  expect(["api_key_revoke", "user_ban"].some(isAboutCatalog)).toBe(false);
  const titles = new Map([["active_headcount", "在职人数"]]);
  expect(missingSubject("query", "active_headcount", titles)).toBe("在职人数");
  expect(missingSubject("query", "人均产出", titles)).toBe("人均产出");
  expect(missingSubject("query", null, titles)).toBe("未指明的内容");
  expect(missingSubject("query", "metric_1f2e", titles)).toBe("未公开或已归档的指标");
  expect(missingSubject("board_tile_run", "0a-1b", titles)).toBe("未公开或已归档的看板");
  expect(missingSubject("artifact_run", "0a-1b", titles)).toBe("未公开或已归档的视图");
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

test("对象用读者认得的名称，看不到的对象不露出标识", () => {
  const titles = new Map([
    ["b1", "经营看板"],
    ["m1", "在职人数"],
    ["m2", "离职人数"],
    ["m3", "离职率"],
  ]);
  const asking = (...ids: string[]) =>
    entry({
      request: {
        kind: "view",
        view: { metrics: ids.map((unit_id) => ({ unit_id })) },
      } as unknown as AuditLogEntry["request"],
    });
  expect(auditSubject(entry({ action: "board_update", target_id: "b1" }), titles)).toEqual({
    title: "经营看板",
    known: true,
  });
  expect(auditSubject(asking("m1", "m2"), titles)?.title).toBe("在职人数、离职人数");
  expect(auditSubject(asking("m1", "m2", "m3"), titles)?.title).toBe("在职人数、离职人数 等 3 项");
  for (const hidden of [
    entry({ action: "board_update", target_id: "b9" }),
    entry({ action: "artifact_run", target_id: "a9" }),
    entry({ unit_id: "secret_metric" }),
    asking("secret_metric"),
  ]) {
    const subject = auditSubject(hidden, titles);
    expect(subject?.known).toBe(false);
    expect(subject?.title).not.toMatch(/b9|a9|secret_metric/);
  }
  expect(auditSubject(asking("metric_0a1b2c3d"), titles)?.title).toBe("临时指标");
  expect(auditSubject(entry({ action: "audit_export" }), titles)).toBeNull();
});

test("看板里的调用能说出跑的是哪个视图，看不到的不露出标识", () => {
  const titles = new Map([
    ["b1", "经营看板"],
    ["v1", "离职率总览"],
  ]);
  const tile = entry({ action: "board_tile_run", target_id: "b1", unit_id: "v1" });
  expect(auditSubject(tile, titles)?.title).toBe("经营看板");
  expect(auditDetail(tile, titles)).toBe("离职率总览");
  expect(auditDetail({ ...tile, unit_id: "v9" }, titles)).toBeNull();
});

test("连续几分钟内读来相同的记录合为一组，成员、对象、结果或来源不同即分开", () => {
  const titles = new Map([["b1", "经营看板"]]);
  let id = 0;
  const tile = (time: string, patch: Partial<AuditLogEntry> = {}) =>
    entry({
      id: ++id,
      action: "board_tile_run",
      target_id: "b1",
      created_at: `2026-11-20T09:${time}Z`,
      ...patch,
    });
  const runs = auditRuns(
    [
      tile("49:10", { row_count: 3 }),
      tile("49:09", { row_count: 36 }),
      tile("49:08", { outcome: "error", error_code: "ABORTED" }),
      tile("49:07", { user_id: "u2" }),
      tile("49:06", { user_id: "u2", channel: "mcp" }),
      tile("40:00", { user_id: "u2", channel: "mcp" }),
    ],
    titles,
  );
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
