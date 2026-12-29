import { type DiagnosticCode, isLocalMetricRef, isLocalUnitId } from "@pa/kernel/protocol";
import type {
  AppErrorCode,
  AuditCounts,
  AuditLogEntry,
  KernelAuditOverview,
} from "@pa/server/console-protocol";

/**
 * Audit actions as the console names them; unknown actions fall back to their id. A `tool.*` action
 * is a tool call that was recorded before it reached the action it asked for.
 */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  "tool.catalog": "浏览目录",
  "tool.lookup": "查找成员",
  "tool.query": "请求查询",
  "tool.create_export": "生成 CSV 下载链接",
  "tool.explain": "请求归因拆解",
  "tool.define_metric": "请求定义指标",
  "tool.certify_metric": "请求发布为官方指标",
  "tool.save_view": "请求存为视图",
  "tool.board": "请求修改看板",
  "tool.list_dimension_values": "请求加载筛选项",
  "tool.rerun_card": "请求重算卡片",
  "tool.metric_recipe": "请求查看指标定义",
  "tool.compare_baseline": "请求对比官方指标",
  "tool.explain_card": "请求拆解卡片",
  "tool.export_csv": "请求导出 CSV",
  query: "查询分析",
  define_metric: "定义个人指标",
  metric_archive: "归档个人指标",
  analyze: "分析",
  card_open: "查看分析卡片",
  card_rerun: "重算卡片",
  metric_recipe: "查看指标定义",
  compare_baseline: "对比官方指标",
  explain: "归因拆解",
  export_csv: "导出 CSV",
  inspect_records: "查看实名明细",
  list_dimension_values: "加载筛选项",
  certify: "发布为官方指标",
  certification_plan: "预检指标认证",
  certification_record: "查看认证依据",
  crystallize: "发布为官方指标",
  artifact_save: "存为视图",
  artifact_run: "打开视图",
  artifact_drift: "检查视图更新",
  artifact_update: "修改视图",
  artifact_restore: "恢复视图",
  artifact_archive: "归档视图",
  artifact_freeze: "固定视图",
  artifact_upgrade: "升级视图",
  board_create: "创建看板",
  board_pin: "添加到看板",
  board_update: "修改看板",
  board_archive: "归档看板",
  board_freeze: "冻结看板",
  board_clone_freeze: "另存为定稿",
  board_tile_run: "打开看板视图",
  board_tile_drift: "检查看板视图更新",
  board_tile_upgrade: "升级看板视图",
  board_upgrade_drift: "批量升级看板视图",
  user_create: "创建成员",
  user_auth_update: "调整成员权限",
  user_password_reset: "重置成员密码",
  user_credentials_revoke: "撤销成员全部访问凭据",
  user_email_correct: "更正成员邮箱",
  user_ban: "停用成员",
  user_unban: "恢复成员",
  access_pack_create: "新建数据权限包",
  access_pack_update: "更新数据权限包",
  access_pack_delete: "删除数据权限包",
  api_key_create: "创建 API 密钥",
  api_key_revoke: "吊销 API 密钥",
  audit_export: "导出使用记录",
  migration_0016_org_grants: "系统整理组织授权",
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

type AuditChannel = NonNullable<AuditLogEntry["channel"]>;
const CHANNEL_LABELS: Record<AuditChannel, string> = {
  mcp: "MCP",
  agent: "AI 助手",
  web: "控制台",
};
export function auditChannel(channel: AuditChannel | null | undefined): string | null {
  return channel ? CHANNEL_LABELS[channel] : null;
}

/** What set an entry apart from a call its user or a model made directly. */
function auditOrigins({
  source,
  proposal_id,
}: Pick<AuditLogEntry, "source" | "proposal_id">): string[] {
  return [
    ...(proposal_id ? ["经提案确认"] : []),
    ...(source === "host_grounding" ? ["提问时自动查询"] : []),
  ];
}

/** Where an entry came from, when that is anything but its user working in the console. */
export function auditContext(entry: Pick<AuditLogEntry, "channel" | "source" | "proposal_id">) {
  const channel = entry.channel === "web" ? null : auditChannel(entry.channel);
  return [...(channel ? [channel] : []), ...auditOrigins(entry)].join(" · ") || null;
}

export function formatSuccessRate({
  count,
  errors,
}: Pick<AuditCounts, "count" | "errors">): string {
  if (count <= 0) return "—";
  const rate = (((count - errors) / count) * 100).toFixed(1);
  if (rate === "100.0" && errors > 0) return ">99.9%";
  if (rate === "0.0" && errors < count) return "<0.1%";
  return `${rate}%`;
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return "—";
  return durationMs < 1000
    ? `${Math.round(durationMs)} 毫秒`
    : `${(durationMs / 1000).toFixed(1)} 秒`;
}

const ERROR_LABELS: Record<DiagnosticCode | AppErrorCode, string> = {
  UNAUTHORIZED: "未登录",
  FORBIDDEN: "权限不足",
  PII_UNAUTHORIZED: "无权查看实名明细",
  ACCESS_UNAUTHORIZED: "无权访问该数据",
  IDENTITY_LEAK_FORBIDDEN: "结果可能暴露个人",
  ANONYMOUS_ENTITY_JOIN_FORBIDDEN: "匿名数据不能关联到人",
  STRICT_ANONYMOUS_FILTER_FORBIDDEN: "匿名数据不支持该筛选",
  STRICT_ANONYMOUS_GROUP_FORBIDDEN: "匿名数据不支持该分组",
  K_ANONYMITY_ROW_OUTPUT_FORBIDDEN: "匿名数据不能逐行查看",
  VALIDATION_ERROR: "输入有误",
  PARAM_INVALID: "参数有误",
  TYPE_MISMATCH: "数据类型不匹配",
  DOMAIN_VIOLATION: "取值超出范围",
  SYNTAX_ERROR: "表达式有误",
  NOT_FOUND: "对象不存在或无权查看",
  REFERENCE_UNKNOWN: "指标或字段不存在",
  GRAPH_INVALID: "计算步骤有误",
  COLUMN_CONFLICT: "列名重复",
  TIME_BINDING_INVALID: "时间字段有误",
  CLOCK_INVALID: "时间范围无效",
  ORG_ATTRIBUTION_AMBIGUOUS: "组织归属不明确",
  SURVIVAL_REQUIRES_SCOPED_ANCHOR: "存续分析缺少起始人群",
  ADDITIVITY_VIOLATION: "指标不能这样汇总",
  LIFECYCLE_INVALID: "指标状态不允许该操作",
  CATALOG_INVALID: "数据目录有误",
  KERNEL_DIAGNOSTICS: "指标定义有误",
  STALE_PUBLICATION: "数据已更新，请重试",
  CONFLICT: "与现有内容冲突",
  SESSION_BUSY: "上一个问题还在处理",
  HANDOFF_UNAVAILABLE: "暂时无法转交",
  LIMIT_EXCEEDED: "超出数量上限",
  RESULT_TOO_LARGE: "结果行数过多",
  TOO_MANY_REQUESTS: "请求过于频繁",
  QUERY_TIMEOUT: "查询超时",
  SERVICE_UNAVAILABLE: "服务暂不可用",
  INTERNAL_ERROR: "服务异常",
  ABORTED: "已取消",
};

export function auditError(code: string | null): string {
  return (code && (ERROR_LABELS as Record<string, string>)[code]) || "其他错误";
}

/**
 * What an entry is about, using server-resolved display titles. An object the reader may not see
 * is described by kind without exposing its identifier; `null` when the action has no object.
 */
export function auditSubject({
  action,
  target_id,
  target_title,
  unit_id,
  unit_title,
  metric_titles,
  request,
}: AuditLogEntry): { title: string; known: boolean } | null {
  const requestedRefs = request && "view" in request ? request.view.metrics : [];
  const requested = requestedRefs.map((metric) => metric.unit_id);
  const known = target_title ?? unit_title;
  if (known) return { title: known, known: true };
  if (request?.kind === "access_pack" && request.pack_name) {
    return { title: request.pack_name, known: true };
  }
  const metrics = requested
    .map((id) =>
      metric_titles && Object.hasOwn(metric_titles, id) ? metric_titles[id] : undefined,
    )
    .filter((title): title is string => title !== undefined);
  if (metrics.length > 0) {
    const more = requested.length > 2 ? ` 等 ${requested.length} 项` : "";
    return { title: metrics.slice(0, 2).join("、") + more, known: true };
  }
  if (target_id && action.startsWith("board_"))
    return { title: "未公开或已归档的看板", known: false };
  if (target_id && action.startsWith("artifact_"))
    return { title: "未公开或已归档的视图", known: false };
  if (target_id && action.startsWith("access_pack_"))
    return { title: "已删除的数据权限包", known: false };
  if (target_id && action.startsWith("user_")) return { title: "已注销成员", known: false };
  const asked = unit_id ? [unit_id, ...requested] : requested;
  if (requestedRefs.some(isLocalMetricRef) || asked.some(isLocalUnitId))
    return { title: "临时指标", known: false };
  if (asked.length > 0) return { title: "目录中没有的指标", known: false };
  return null;
}

/** Whether something not found was looked for in the catalog, rather than among accounts and keys. */
export function isAboutCatalog(action: string): boolean {
  return !/^(?:user|api_key|audit|access_pack)_/.test(action);
}

/**
 * What a group of misses was about: the server-resolved title, or the name the caller made up.
 * Identifiers the console gave out itself say nothing to a reader, so they become what they stand for.
 */
export function missingSubject(action: string, id: string | null, resolvedTitle?: string): string {
  if (!id) return "未指明的内容";
  if (resolvedTitle) return resolvedTitle;
  if (action.startsWith("board_")) return "未公开或已归档的看板";
  if (action.startsWith("artifact_")) return "未公开或已归档的视图";
  if (isLocalUnitId(id)) return "临时指标";
  return id.startsWith("metric_") ? "未公开或已归档的指标" : id;
}

/** Which view or metric a call ran, when what it is about is the board that holds it. */
export function auditDetail({
  target_id: _targetId,
  target_title: _targetTitle,
  ...call
}: AuditLogEntry): string | null {
  const ran = auditSubject(call);
  return ran?.known ? ran.title : null;
}

export function auditCell({ request, metric_titles }: AuditLogEntry) {
  if (request?.kind !== "records") return;
  const key = request.measure;
  const name = key && metric_titles && Object.hasOwn(metric_titles, key) ? metric_titles[key] : key;
  return (
    [request.scope === "overall" ? "整体" : request.scope === "cell" ? "分组" : undefined, name]
      .filter(Boolean)
      .join(" · ") || undefined
  );
}

const RUN_GAP_MS = 5 * 60_000;

/**
 * Entries, newest first, with those that read the same and follow within minutes held together:
 * opening one board records a call for each of its cards.
 */
export function auditRuns(entries: readonly AuditLogEntry[]): AuditLogEntry[][] {
  const reads = (entry: AuditLogEntry) =>
    JSON.stringify([
      entry.user_id,
      entry.action,
      entry.outcome,
      entry.error_code,
      auditContext(entry),
      auditSubject(entry)?.title,
    ]);
  const runs: AuditLogEntry[][] = [];
  for (const entry of entries) {
    const run = runs.at(-1);
    const next = run?.at(-1);
    if (
      run &&
      next &&
      Date.parse(next.created_at) - Date.parse(entry.created_at) <= RUN_GAP_MS &&
      reads(next) === reads(entry)
    )
      run.push(entry);
    else runs.push([entry]);
  }
  return runs;
}

/**
 * Formats `accessed_sources` honestly across historical and current entries:
 * `null` means tracking did not exist yet; `[]` renders empty; non-empty maps via `sourceTitle`.
 */
export function formatAccessedSources(
  accessedSources: readonly string[] | null,
  sourceTitle: (sourceId: string) => string,
): string {
  if (accessedSources === null) return "历史记录未采集";
  if (accessedSources.length === 0) return "";
  return accessedSources.map(sourceTitle).join("、");
}

/** What narrows the entries of the audit log. */
export type AuditEntryFilter = {
  action?: string;
  user_id?: string;
  outcome?: "ok" | "error";
};

type AuditMember = Pick<
  KernelAuditOverview["by_user"][number],
  "user_id" | "user_name" | "user_email"
>;

export function auditMemberLabel({ user_name, user_email }: Omit<AuditMember, "user_id">): string {
  return user_name || user_email || "已注销用户";
}

/**
 * Members to filter by: those within the other filters and always the one chosen, whom `everyone`
 * may still name. Members sharing a name are told apart by email.
 */
export function auditMemberOptions(
  members: readonly AuditMember[],
  everyone: readonly AuditMember[],
  chosen: string | undefined,
): { value: string; label: string }[] {
  const listed = [...members];
  if (chosen && !members.some((member) => member.user_id === chosen))
    listed.push(everyone.find((member) => member.user_id === chosen) ?? { user_id: chosen });
  const names = listed.map(auditMemberLabel);
  return listed.map((member, i) => ({
    value: member.user_id,
    label:
      member.user_email && names.indexOf(names[i]!) !== names.lastIndexOf(names[i]!)
        ? `${names[i]} · ${member.user_email}`
        : names[i]!,
  }));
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
  "访问数据源",
  "隐藏单元格数",
  "未满观察期样本排除记录",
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
  sourceTitle: (sourceId: string) => string,
): (string | number | null)[][] {
  return [
    AUDIT_CSV_HEADER,
    ...entries.map((r) => [
      r.created_at,
      r.user_name ?? "",
      r.user_email ?? "",
      auditActionLabel(r.action),
      auditChannel(r.channel) ?? "",
      auditOrigins(r).join("、"),
      r.proposal_id ?? "",
      r.run_id ?? "",
      r.unit_id ?? "",
      r.unit_version ?? "",
      r.publication_version ?? "",
      formatAccessedSources(r.accessed_sources, sourceTitle),
      r.suppressed_cell_count,
      r.has_censored_samples ? "有" : "",
      r.row_count,
      r.outcome === "ok" ? "成功" : auditError(r.error_code),
      r.error_code,
      r.duration_ms,
      r.request ? JSON.stringify(r.request) : "",
    ]),
  ];
}
