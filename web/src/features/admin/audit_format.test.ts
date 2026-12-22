import { expect, test } from "bun:test";
import type { AuditLogEntry } from "@pa/server/console-protocol";
import { auditActionLabel, auditChannel, auditCsvRows, auditError } from "./audit_format";

const entry = (extra: Partial<AuditLogEntry>): AuditLogEntry => ({
  id: 1,
  user_id: "u1",
  action: "query",
  sensitivity_tags: [],
  suppressed_cell_count: 0,
  censored_count: 0,
  row_count: 3,
  outcome: "ok",
  error_code: null,
  duration_ms: 12,
  created_at: "2026-12-01T00:00:00.000Z",
  ...extra,
});

test("审计导出每条记录一行，动作、敏感域与错误码使用控制台名称", () => {
  const rows = auditCsvRows(
    [
      entry({
        user_name: "Alice",
        user_email: "alice@example.test",
        channel: "agent",
        source: "host_grounding",
        run_id: "r1",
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
    "宿主预接地",
    "",
    "r1",
    "",
    "",
    "",
    "",
    0,
    0,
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
    0,
    null,
    "请求已取消",
    "ABORTED",
    null,
    "",
  ]);
  expect(auditError("RESULT_TOO_LARGE")).toBe("结果超过行数上限");
  expect(auditError("TOO_MANY_REQUESTS")).toBe("请求过多");
  expect(auditError("QUERY_TIMEOUT")).toBe("查询超时");
  expect(auditActionLabel("board_clone_freeze")).toBe("另存定稿汇报");
  expect(auditActionLabel("artifact_drift")).toBe("比对视图漂移");
});

test("账号、密钥、看板卡片与审计导出动作都有各不相同的中文名称", () => {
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
  expect((["mcp", "agent", "web", null] as const).map(auditChannel)).toEqual([
    "MCP",
    "AI 助手",
    "控制台",
    "—",
  ]);
});
