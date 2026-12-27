import { periodText, spanText } from "@pa/kernel/protocol";
import type { AdminCatalogSource } from "@pa/server/console-protocol";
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
  source: Pick<AdminCatalogSource, "privacy_tier" | "k_anonymity">,
): string | null {
  const rules = [
    ...(source.privacy_tier === "governed_business"
      ? []
      : [PRIVACY_TIER_LABELS[source.privacy_tier]]),
    ...(source.k_anonymity ? [`少于 ${source.k_anonymity} 人隐藏`] : []),
  ];
  return rules.join("，") || null;
}

/** Sources with the same restrictions can be checked together in the rule sheet. */
export function groupProtections(sources: readonly AdminCatalogSource[]) {
  type Group = { rule: string | null; slices: string[]; sources: AdminCatalogSource[] };
  const groups = new Map<string, Group>();
  for (const source of sources) {
    const rule = protectionRule(source);
    const slices = (source.safe_slice_dimensions ?? []).map(
      (name) => source.columns.find((column) => column.name === name)?.title ?? name,
    );
    if (!rule && !slices.length) continue;
    const key = JSON.stringify([rule, slices]);
    const group = groups.get(key);
    if (group) group.sources.push(source);
    else groups.set(key, { rule, slices, sources: [source] });
  }
  return [...groups.values()];
}

/** The last day of a clock point, by which points of different grains compare. */
function lastDay(point: string): string {
  const [year = "", part = "", day] = point.split("-");
  if (day) return point;
  const month = part.startsWith("Q") ? Number(part.slice(1)) * 3 : Number(part || 12);
  return new Date(Date.UTC(Number(year), month, 0)).toISOString().slice(0, 10);
}

/**
 * How far the data reaches: one point where every source has got to the same day, in whatever
 * grain it says so, and otherwise the earliest and the latest, since no single one is true of all.
 */
export function watermarkSpan(
  watermarks: Readonly<Record<string, string>>,
): { text: string; uneven: boolean } | undefined {
  const reached = Object.values(watermarks)
    .map((point) => ({ point, day: lastDay(point) }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.point.length - b.point.length);
  const [earliest, latest] = [reached[0], reached.at(-1)];
  if (!earliest || !latest) return undefined;
  return earliest.day === latest.day
    ? { text: periodText(earliest.point), uneven: false }
    : { text: spanText(earliest.point, latest.point), uneven: true };
}
