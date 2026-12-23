import { periodText } from "@pa/kernel/protocol";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { PRIVACY_TIER_LABELS } from "#/shared/labels";

// 发布名称由语义包自定，只约定带期次时写成独立的一段；紧跟字母或数字的是摘要，不是日期。
const VINTAGE_PERIOD_RE =
  /(?<![0-9A-Za-z])(20\d{2})[-_.]?(0[1-9]|1[0-2])(?:[-_.]?(0[1-9]|[12]\d|3[01]))?(?![0-9a-z])/;

export type ReleaseGroup = {
  /** `null` gathers the releases whose name carries no period. */
  period: string | null;
  vintages: string[];
  current: boolean;
};

/** Retained releases by the period in their name, newest first; the current one leads its group. */
export function groupReleases(vintages: readonly string[], current: string): ReleaseGroup[] {
  const groups = new Map<string, ReleaseGroup & { order: string }>();
  for (const vintage of vintages) {
    const parts = VINTAGE_PERIOD_RE.exec(vintage);
    const order = parts ? parts.slice(1).filter(Boolean).join("-") : "";
    const group = groups.get(order) ?? {
      period: parts ? periodText(order) : null,
      vintages: [],
      current: false,
      order,
    };
    if (vintage === current) {
      group.current = true;
      group.vintages.unshift(vintage);
    } else group.vintages.push(vintage);
    groups.set(order, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.order.localeCompare(a.order))
    .map(({ order: _, ...group }) => group);
}

/** How a source is protected beyond the standard rules; `null` when it is not. */
export function protectionRule(
  source: Pick<WorkspaceSource, "privacy_tier" | "k_anonymity">,
): string | null {
  const rules = [
    ...(source.privacy_tier === "governed_business"
      ? []
      : [PRIVACY_TIER_LABELS[source.privacy_tier]]),
    ...(source.k_anonymity ? [`少于 ${source.k_anonymity} 人隐藏`] : []),
  ];
  return rules.join("，") || null;
}
