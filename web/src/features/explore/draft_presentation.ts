import {
  type PresentationCapabilities,
  getPresentationCapabilities,
  type CatalogDto,
  type ChannelPool,
  type Presentation,
  type PresentationType,
  type QueryResult,
  type SemanticQuery,
  validatePresentationIntent,
} from "@pa/semantic";

export function deriveChannelPoolFromDraft(
  query: SemanticQuery,
  catalog?: CatalogDto,
): ChannelPool {
  const dimensions = [...(query.dimensions ?? [])];
  const measures = query.columns.map((col) => col.key);
  const scales: Record<string, string> = {};
  for (const col of query.columns) {
    if (col.kind === "metric") {
      const m = catalog?.measures.find((item) => item.id === col.metric);
      const format = m?.format ?? "decimal";
      scales[col.key] = format;
    } else if (col.kind === "percent_of_total") {
      scales[col.key] = "percent";
    } else {
      scales[col.key] = col.format ?? "decimal";
    }
  }
  const hasTime =
    ("grain" in query.time && query.time.grain !== undefined && query.time.grain !== "total") ||
    ("compare" in query.time && Boolean(query.time.compare)) ||
    (query.time.kind === "observation" &&
      (query.time.selection.kind === "trend" ||
        query.time.selection.kind === "last_n" ||
        (query.time.selection.kind === "occurrences" && query.time.selection.ids.length > 1) ||
        (query.time.selection.kind === "occurrence" && Boolean(query.time.selection.compare_id))));
  return { dimensions, measures, scales, hasTime };
}

type Channels = NonNullable<PresentationCapabilities["chart"]>["channels"];
type ChartFormOption = { enabled: true; channels?: Channels } | { enabled: false; reason: string };

export function chartFormOption(
  type: PresentationType,
  pool: ChannelPool,
  result?: QueryResult | null,
): ChartFormOption {
  if (type === "table") return { enabled: true };
  const unavailable = "当前结果无法使用此图型";
  if (result) {
    const { chart, reason } = getPresentationCapabilities(result, { type });
    return chart
      ? { enabled: true, channels: chart.channels }
      : { enabled: false, reason: reason ?? unavailable };
  }
  try {
    const { x, y, y2, groupBy } = validatePresentationIntent({ type }, pool);
    return y
      ? { enabled: true, channels: { x, y, y2, groupBy } }
      : { enabled: false, reason: unavailable };
  } catch (error) {
    return { enabled: false, reason: error instanceof Error ? error.message : unavailable };
  }
}

export function switchPresentationType(
  current: Presentation,
  nextType: PresentationType,
  channels?: Channels,
): Presentation {
  if (current.type === nextType) return current;
  if (nextType === "table") return { type: "table" };
  const groupBy = channels?.groupBy;
  const oldPrefs = current.preferences;
  let nextPreferences: Presentation["preferences"];
  if (nextType === "line" || nextType === "bar") {
    const series = !groupBy && oldPrefs?.series ? oldPrefs.series : undefined;
    const valueLabels =
      oldPrefs?.value_labels === "main" && groupBy ? "all" : oldPrefs?.value_labels;
    if (series || valueLabels) {
      nextPreferences = {
        ...(series ? { series } : {}),
        ...(valueLabels ? { value_labels: valueLabels } : {}),
      };
    }
  }
  return {
    type: nextType,
    ...(channels ?? {}),
    ...(nextPreferences ? { preferences: nextPreferences } : {}),
  };
}
