import type { AuditCounts } from "@pa/kernel/protocol";

/** Kernel audit actions as the console names them; unknown actions fall back to their id. */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  query: "查询分析",
  define_metric: "定义个人指标",
  analyze: "分析",
  card_rerun: "重算视图",
  compare_baseline: "基线对比",
  export_csv: "导出 CSV",
  inspect_records: "查看明细",
  crystallize: "沉淀官方指标",
  artifact_save: "存为视图",
  artifact_run: "运行视图",
  artifact_archive: "归档视图",
  artifact_freeze: "冻结看板",
  artifact_upgrade: "升级视图版本",
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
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
