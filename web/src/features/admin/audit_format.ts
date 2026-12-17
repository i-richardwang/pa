import type { AuditCounts } from "@pa/kernel/protocol";

/** Kernel audit actions as the console names them; unknown actions fall back to their id. */
const AUDIT_ACTION_LABELS: Record<string, string> = {
  analyze: "分析",
  card_rerun: "重算卡片",
  compare_baseline: "基线对比",
  export_csv: "导出 CSV",
  inspect_records: "查看明细",
  crystallize: "凝结官方积木",
  artifact_save: "存为卡片",
  artifact_run: "运行卡片",
  artifact_archive: "归档卡片",
  artifact_freeze: "冻结画布",
  artifact_upgrade: "升级卡片版本",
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
