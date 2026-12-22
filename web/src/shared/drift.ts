import type { QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";

type DriftLine = { label: string; detail: string; drifted: boolean };

/** Logic, closure and vintage drift as reader-facing lines; the clock never counts as drift. */
export function describeDrift(drift: ArtifactDrift): DriftLine[] {
  if ("status" in drift) return [{ label: "状态", detail: drift.message, drifted: false }];
  const lines: DriftLine[] = [
    {
      label: "逻辑",
      detail:
        drift.logic.status === "following"
          ? `跟随官方指标 · 当前 ${drift.logic.latest_version}`
          : drift.logic.status === "drifted"
            ? `锁定 ${drift.logic.resolved_version} · 官方已升级至 ${drift.logic.latest_version}`
            : `锁定 ${drift.logic.resolved_version} · 已是最新`,
      drifted: drift.logic.status === "drifted",
    },
    {
      label: "数据",
      detail:
        drift.vintage.status === "drifted"
          ? `锁定 ${drift.vintage.resolved_vintage} · 已有新发布 ${drift.vintage.current_vintage}`
          : `读取 ${drift.vintage.resolved_vintage}`,
      drifted: drift.vintage.status === "drifted",
    },
  ];
  if (drift.closure?.status === "drifted") {
    lines.push({ label: "依赖", detail: "引用的指标或数据源定义已变化", drifted: true });
  }
  return lines;
}

/** Which pins an upgrade of a drifted view would move; drifted dependencies count as logic. */
export function driftTargets(drift: ArtifactDrift): { logic: boolean; vintage: boolean } {
  if ("status" in drift) return { logic: false, vintage: false };
  return {
    logic: drift.logic.status === "drifted" || drift.closure?.status === "drifted",
    vintage: drift.vintage.status === "drifted",
  };
}

/** Empty-state explanation for tile drift comparison; returns null when per-cell deltas exist. */
export function driftEmptyMessage(
  data: Pick<
    QueryComparison,
    "comparable" | "note" | "overall_delta" | "deltas" | "suppressed_delta_count"
  >,
): string | null {
  if (!data.comparable) {
    return (
      data.note ??
      "锁定版本与最新版本的输出列或维度结构已变化，无法逐格比对（请查看上方结构变化后按需升级）"
    );
  }
  if (data.overall_delta?.length) return null;
  if (data.deltas.length === 0 && data.suppressed_delta_count > 0) {
    return "可比单元格均因少于最小样本量而隐藏，未计算差值";
  }
  if (data.deltas.length === 0) {
    return "锁定版本与最新版本之间没有可对齐的共同维度行";
  }
  return null;
}
