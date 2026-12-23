import type { QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";

type DriftLine = {
  label: string;
  detail: string;
  drifted: boolean;
  /** The versions behind the sentence, for whoever has to trace them. */
  versions?: string;
};

/** Logic, closure and vintage drift as reader-facing lines; the clock never counts as drift. */
export function describeDrift(drift: ArtifactDrift): DriftLine[] {
  if ("status" in drift) return [{ label: "状态", detail: drift.message, drifted: false }];
  const { logic, vintage, closure } = drift;
  const lines: DriftLine[] = [
    {
      label: "口径",
      detail:
        logic.status === "following"
          ? "跟随官方口径"
          : logic.status === "drifted"
            ? "口径有新版本"
            : "已是最新",
      drifted: logic.status === "drifted",
      versions: `${logic.resolved_version} → ${logic.latest_version}`,
    },
    {
      label: "数据",
      detail:
        vintage.status === "drifted"
          ? "有新发布的数据"
          : vintage.status === "following"
            ? "始终读取最新数据"
            : "已是最新",
      drifted: vintage.status === "drifted",
      versions: `${vintage.resolved_vintage} → ${vintage.current_vintage}`,
    },
  ];
  if (closure?.status === "drifted") {
    lines.push({ label: "依赖", detail: "引用的指标或数据源定义有变化", drifted: true });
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
    return data.note ?? "结果的列或维度已经变化，无法逐项比较";
  }
  if (data.overall_delta?.length) return null;
  if (data.deltas.length === 0 && data.suppressed_delta_count > 0) {
    return "人数过少的结果已隐藏，没有可比较的数值";
  }
  if (data.deltas.length === 0) {
    return "两个版本没有相同的分组，无法比较";
  }
  return null;
}
