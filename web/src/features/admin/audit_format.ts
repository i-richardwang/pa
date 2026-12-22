import type { AuditCounts, AuditLogEntry } from "@pa/server/console-protocol";

/** Kernel audit actions as the console names them; unknown actions fall back to their id. */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  "tool.catalog": "工具 · 浏览目录",
  "tool.lookup": "工具 · 查找成员",
  "tool.query": "工具 · 查询分析",
  "tool.explain": "工具 · 归因拆解",
  "tool.define_metric": "工具 · 定义指标",
  "tool.certify_metric": "工具 · 认证指标",
  "tool.save_view": "工具 · 保存视图",
  "tool.board": "工具 · 管理看板",
  "tool.list_dimension_values": "卡片 · 加载筛选项",
  "tool.rerun_card": "卡片 · 重算视图",
  "tool.compare_baseline": "卡片 · 基线对比",
  "tool.explain_card": "卡片 · 归因拆解",
  "tool.export_csv": "卡片 · 导出 CSV",
  query: "查询分析",
  define_metric: "定义个人指标",
  metric_archive: "归档个人指标",
  analyze: "分析",
  card_rerun: "重算视图",
  compare_baseline: "基线对比",
  explain: "归因拆解",
  export_csv: "导出 CSV",
  inspect_records: "查看实名明细",
  list_dimension_values: "加载筛选项",
  crystallize: "沉淀官方指标",
  artifact_save: "存为视图",
  artifact_run: "运行视图",
  artifact_drift: "比对视图漂移",
  artifact_update: "更新视图",
  artifact_restore: "恢复视图",
  artifact_archive: "归档视图",
  artifact_freeze: "冻结看板",
  artifact_upgrade: "升级视图版本",
  board_create: "创建看板",
  board_pin: "添加视图到看板",
  board_update: "更新看板",
  board_archive: "归档看板",
  board_freeze: "冻结看板",
  board_clone_freeze: "另存定稿汇报",
  board_tile_run: "运行看板卡片",
  board_tile_drift: "比对看板卡片漂移",
  board_tile_upgrade: "升级看板卡片",
  board_upgrade_drift: "批量升级看板漂移",
  user_create: "创建用户",
  user_auth_update: "调整用户授权",
  user_password_reset: "重置用户密码",
  user_ban: "停用用户",
  user_unban: "恢复用户",
  api_key_create: "创建 API 密钥",
  api_key_revoke: "撤销 API 密钥",
  audit_export: "导出审计记录",
  migration_0016_org_grants: "迁移 · 组织授权归一为部门编号",
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

const CHANNEL_LABELS: Record<NonNullable<AuditLogEntry["channel"]>, string> = {
  mcp: "MCP",
  agent: "AI 助手",
  web: "控制台",
};
export function auditChannel(channel: AuditLogEntry["channel"] | null): string {
  return channel ? CHANNEL_LABELS[channel] : "—";
}

/** What set an entry apart from a call its user or a model made directly. */
export function auditOrigins({
  source,
  proposal_id,
}: Pick<AuditLogEntry, "source" | "proposal_id">): string[] {
  return [
    ...(proposal_id ? ["经提案确认"] : []),
    ...(source === "host_grounding" ? ["宿主预接地"] : []),
  ];
}

export function formatSuccessRate({
  count,
  errors,
}: Pick<AuditCounts, "count" | "errors">): string {
  return count > 0 ? `${(((count - errors) / count) * 100).toFixed(1)}%` : "—";
}

export function formatDuration(durationMs: number | null): string {
  return durationMs === null ? "—" : `${Math.round(durationMs)} ms`;
}

const messages: Record<string, string> = {
  FORBIDDEN: "权限不足",
  PII_UNAUTHORIZED: "未授权实名下钻",
  VALIDATION_ERROR: "输入校验失败",
  PARAM_INVALID: "参数无效",
  NOT_FOUND: "对象不可见或不存在",
  CONFLICT: "版本冲突",
  STALE_PUBLICATION: "发布版本已变化",
  KERNEL_DIAGNOSTICS: "口径校验失败",
  INTERNAL_ERROR: "服务异常",
  ABORTED: "请求已取消",
  RESULT_TOO_LARGE: "结果超过行数上限",
  TOO_MANY_REQUESTS: "请求过多",
  QUERY_TIMEOUT: "查询超时",
  SERVICE_UNAVAILABLE: "服务暂不可用",
};
export function auditError(code: string | null) {
  return code ? (messages[code] ?? code) : "报错";
}

const AUDIT_CSV_HEADER = [
  "时间",
  "成员",
  "邮箱",
  "动作",
  "渠道",
  "来源",
  "提案标识",
  "运行标识",
  "指标",
  "版本",
  "数据发布",
  "敏感域",
  "隐藏单元格数",
  "未满期数",
  "行数",
  "结果",
  "错误码",
  "耗时（毫秒）",
  "请求",
];

/**
 * Header and one row per audit entry for the CSV export. A row keeps what the action asked for as
 * JSON, so it reads without the run it produced; never row contents.
 */
export function auditCsvRows(
  entries: readonly AuditLogEntry[],
  sensitivityTitle: (tag: string) => string,
): (string | number | null)[][] {
  return [
    AUDIT_CSV_HEADER,
    ...entries.map((r) => [
      r.created_at,
      r.user_name ?? "",
      r.user_email ?? "",
      auditActionLabel(r.action),
      r.channel ? auditChannel(r.channel) : "",
      auditOrigins(r).join("、"),
      r.proposal_id ?? "",
      r.run_id ?? "",
      r.unit_id ?? "",
      r.unit_version ?? "",
      r.publication_version ?? "",
      r.sensitivity_tags.map(sensitivityTitle).join("、"),
      r.suppressed_cell_count,
      r.censored_count,
      r.row_count,
      r.outcome === "ok" ? "成功" : auditError(r.error_code),
      r.error_code,
      r.duration_ms,
      r.request ? JSON.stringify(r.request) : "",
    ]),
  ];
}
