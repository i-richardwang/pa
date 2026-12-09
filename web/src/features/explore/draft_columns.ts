import { metricDisplayTitle } from "#/lib/query_history";
import type { CatalogDto, Presentation, ValueFormat } from "@pa/semantic";
import {
  canonicalSerialize,
  type CalcColumn,
  type CalcOperand,
  type CalcOperator,
  defaultCalcFormat,
  defaultCalcTitle,
  type MetricColumn,
  nextColumnKey,
  type PercentOfTotalColumn,
  type QueryColumn,
  type WorkbenchDraft,
} from "./draft_types";
import { defaultExploreTime } from "./draft_validation";

export function addMetricColumn(
  draft: WorkbenchDraft,
  metricId: string,
  catalog?: CatalogDto,
): WorkbenchDraft {
  const key = nextColumnKey(draft.query, metricId, catalog, [metricId]);
  const column: MetricColumn = { kind: "metric", key, metric: metricId };
  const untouchedTime =
    draft.query.columns.length === 0 &&
    canonicalSerialize(draft.query.time) === canonicalSerialize(defaultExploreTime(catalog));
  const nextTime = untouchedTime ? defaultExploreTime(catalog, [metricId]) : draft.query.time;
  return {
    ...draft,
    query: {
      ...draft.query,
      time: nextTime,
      columns: [...draft.query.columns, column],
    },
  };
}

export function addPercentOfTotalColumn(
  draft: WorkbenchDraft,
  metricId: string,
  overDimension: string,
  catalog?: CatalogDto,
  title?: string,
): WorkbenchDraft {
  const key = nextColumnKey(draft.query, `${metricId}_share`, catalog, [metricId]);
  const column: PercentOfTotalColumn = {
    kind: "percent_of_total",
    key,
    metric: metricId,
    over_dimension: overDimension,
    title: title?.trim() || `${metricDisplayTitle(catalog, metricId)}占比`,
  };
  return {
    ...draft,
    query: {
      ...draft.query,
      columns: [...draft.query.columns, column],
    },
  };
}

export function addCalcColumn(
  draft: WorkbenchDraft,
  params: {
    op: CalcOperator;
    left: CalcOperand;
    right: CalcOperand;
    title?: string;
    format?: ValueFormat;
    decimals?: number;
  },
  catalog?: CatalogDto,
): WorkbenchDraft {
  const opSlug: Record<CalcOperator, string> = {
    "+": "sum",
    "-": "diff",
    "*": "prod",
    "/": "ratio",
    pct_diff: "pct_diff",
  };
  const key = nextColumnKey(draft.query, `calc_${opSlug[params.op]}`, catalog);
  const title =
    params.title?.trim() ||
    defaultCalcTitle(params.op, params.left, params.right, draft.query.columns, catalog);
  const column: CalcColumn = {
    kind: "calc",
    key,
    title,
    expr: { op: params.op, left: params.left, right: params.right },
    format: params.format ?? defaultCalcFormat(params.op),
    ...(params.decimals !== undefined ? { decimals: params.decimals } : {}),
  };
  return {
    ...draft,
    query: {
      ...draft.query,
      columns: [...draft.query.columns, column],
    },
  };
}

export function updateColumn(
  draft: WorkbenchDraft,
  columnKey: string,
  updater: (column: QueryColumn) => QueryColumn,
): WorkbenchDraft {
  let changed = false;
  const columns = draft.query.columns.map((column) => {
    if (column.key !== columnKey) return column;
    changed = true;
    const next = updater(column);
    if (next.kind === "metric") {
      const cleanedTitle = next.title?.trim() || undefined;
      const cleanedFilters = next.filters && next.filters.length > 0 ? next.filters : undefined;
      return {
        kind: "metric" as const,
        key: next.key,
        metric: next.metric,
        ...(cleanedTitle ? { title: cleanedTitle } : {}),
        ...(next.time ? { time: next.time } : {}),
        ...(cleanedFilters ? { filters: cleanedFilters } : {}),
      };
    }
    if (next.kind === "percent_of_total") {
      const cleanedTitle = next.title?.trim() || undefined;
      return {
        kind: "percent_of_total" as const,
        key: next.key,
        metric: next.metric,
        over_dimension: next.over_dimension,
        ...(cleanedTitle ? { title: cleanedTitle } : {}),
      };
    }
    return {
      kind: "calc" as const,
      key: next.key,
      title: next.title.trim() || column.title || "计算列",
      expr: next.expr,
      ...(next.format ? { format: next.format } : {}),
      ...(next.decimals !== undefined ? { decimals: next.decimals } : {}),
    };
  });
  if (!changed) return draft;
  return {
    ...draft,
    query: {
      ...draft.query,
      columns,
    },
  };
}

export function reorderColumn(draft: WorkbenchDraft, index: number, delta: -1 | 1): WorkbenchDraft {
  const columns = draft.query.columns;
  const target = index + delta;
  if (index < 0 || index >= columns.length || target < 0 || target >= columns.length) {
    return draft;
  }
  const next = [...columns];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return {
    ...draft,
    query: {
      ...draft.query,
      columns: next,
    },
  };
}

function cleanPresentationForRemovedColumns(
  presentation: Presentation,
  removedKeys: ReadonlySet<string>,
): Presentation {
  if (presentation.type === "table") return presentation;
  const kept = (keys: string[] = []) => keys.filter((key) => !removedKeys.has(key));
  if (presentation.type === "kpi" || presentation.type === "pie") {
    const { y, ...intent } = presentation;
    const primary = kept(y);
    return { ...intent, ...(primary.length > 0 && { y: primary }) };
  }
  const { y, y2, preferences, ...intent } = presentation;
  const primary = kept(y);
  const secondary = kept(y2);
  const { series, ...otherPreferences } = preferences ?? {};
  const styles = Object.entries(series ?? {}).filter(([key]) => !removedKeys.has(key));
  const keptPreferences = styles.length
    ? { ...otherPreferences, series: Object.fromEntries(styles) }
    : otherPreferences;
  const left = primary.length ? primary : secondary;
  return {
    ...intent,
    ...(left.length > 0 && { y: left }),
    ...(primary.length > 0 && secondary.length > 0 && { y2: secondary }),
    ...(Object.keys(keptPreferences).length > 0 && { preferences: keptPreferences }),
  };
}

export function removeColumn(draft: WorkbenchDraft, columnKey: string): WorkbenchDraft {
  const cols = draft.query.columns;
  if (!cols.some((col) => col.key === columnKey)) return draft;
  const removed = new Set<string>([columnKey]);
  let prevSize = 0;
  while (prevSize !== removed.size) {
    prevSize = removed.size;
    for (const col of cols) {
      if (
        col.kind === "calc" &&
        [col.expr.left, col.expr.right].some(
          (operand) => typeof operand === "string" && removed.has(operand),
        )
      ) {
        removed.add(col.key);
      }
    }
  }
  const nextColumns = cols.filter((col) => !removed.has(col.key));
  const nextHaving = draft.query.having?.filter((rule) => !removed.has(rule.column));
  const nextSort =
    draft.query.sort?.kind === "column" && removed.has(draft.query.sort.column)
      ? undefined
      : draft.query.sort;
  return {
    ...draft,
    query: {
      ...draft.query,
      columns: nextColumns,
      having: nextHaving && nextHaving.length > 0 ? nextHaving : undefined,
      sort: nextSort,
    },
    presentation: cleanPresentationForRemovedColumns(draft.presentation, removed),
  };
}
