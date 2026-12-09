import { queryRunTitle, DEFAULT_DRAFT_NAME, metricDisplayTitle } from "#/lib/query_history";
import {
  defaultPresentation,
  deriveChannelPoolFromQuery,
  reconcilePresentation,
  type CatalogDto,
  type Presentation,
  type ReportDto,
  type SemanticQuery,
  type TimeSpec,
} from "@pa/semantic";
import { removeColumn } from "./draft_columns";
import { canonicalSerialize, type QueryFilter, type WorkbenchDraft } from "./draft_types";
import { defaultExploreTime } from "./draft_validation";

export function createEmptyDraft(options?: {
  metric?: string;
  dim?: string;
  catalog?: CatalogDto;
}): WorkbenchDraft {
  const catalog = options?.catalog;
  const metrics = options?.metric ? [options.metric] : [];
  const query: SemanticQuery = {
    ...(options?.dim ? { dimensions: [options.dim] } : {}),
    time: defaultExploreTime(catalog, metrics),
    columns: metrics.map((metric) => ({ kind: "metric", key: metric, metric })),
  };
  return withDerivedPresentation(
    {
      name: options?.metric ? metricDisplayTitle(catalog, options.metric) : DEFAULT_DRAFT_NAME,
      query,
      presentation: { type: "table" },
      autoPresentation: true,
      visibility: "private",
      is_official: false,
    },
    catalog,
  );
}

export function withDerivedPresentation(
  draft: WorkbenchDraft,
  catalog: CatalogDto | undefined,
): WorkbenchDraft {
  if (!draft.autoPresentation || !catalog) return draft;
  const presentation = defaultPresentation(draft.query, catalog);
  return canonicalSerialize(presentation) === canonicalSerialize(draft.presentation)
    ? draft
    : { ...draft, presentation };
}

export function draftFromReport(report: ReportDto): WorkbenchDraft {
  return {
    name: report.name,
    query: report.query_ir,
    presentation: report.presentation,
    autoPresentation: false,
    visibility: report.visibility,
    is_official: report.is_official,
  };
}

export function draftFromQueryRun(
  run: { query: SemanticQuery; presentation: Presentation; structure_title?: string },
  catalog?: CatalogDto,
): WorkbenchDraft {
  return {
    name: queryRunTitle(run.query, run.structure_title, catalog),
    query: run.query,
    presentation: run.presentation,
    autoPresentation: false,
    visibility: "private",
    is_official: false,
  };
}

export function setIncludeTotals(
  draft: WorkbenchDraft,
  enabled: boolean,
  catalog: CatalogDto,
): WorkbenchDraft {
  const query: SemanticQuery = { ...draft.query, summary: enabled ? "grand_total" : undefined };
  const view = draft.presentation;
  const presentation =
    view.type === "table" && view.columns
      ? reconcilePresentation(
          view,
          deriveChannelPoolFromQuery(query, catalog, { viewType: "table" }),
          { includeTotals: enabled },
        )
      : view;
  return { ...draft, query, presentation };
}

export function setDraftTime(draft: WorkbenchDraft, time: TimeSpec): WorkbenchDraft {
  return {
    ...draft,
    query: {
      ...draft.query,
      time,
    },
  };
}

export function setDraftPresentation(
  draft: WorkbenchDraft,
  presentation: Presentation,
): WorkbenchDraft {
  return {
    ...draft,
    presentation,
    autoPresentation: false,
  };
}

export function clearDraftOrgFilter(draft: WorkbenchDraft): WorkbenchDraft {
  const { org_filter: _orgFilter, ...query } = draft.query;
  return { ...draft, query };
}

export function setDraftSort(draft: WorkbenchDraft, sort: SemanticQuery["sort"]): WorkbenchDraft {
  return { ...draft, query: { ...draft.query, sort } };
}

export function setDraftHaving(
  draft: WorkbenchDraft,
  having: SemanticQuery["having"],
): WorkbenchDraft {
  return {
    ...draft,
    query: {
      ...draft.query,
      having: having && having.length > 0 ? having : undefined,
    },
  };
}

export function addDimension(draft: WorkbenchDraft, dimId: string): WorkbenchDraft {
  const current = draft.query.dimensions ?? [];
  if (current.includes(dimId)) return draft;
  return {
    ...draft,
    query: {
      ...draft.query,
      dimensions: [...current, dimId],
    },
  };
}

// 维度改名或移除时，同步更新排序与呈现中引用该维度的位置。
function replaceSortDimension(
  sort: SemanticQuery["sort"],
  from: string,
  to?: string,
): SemanticQuery["sort"] {
  if (sort?.kind === "dimension")
    return sort.dimension !== from ? sort : to ? { ...sort, dimension: to } : undefined;
  if (sort?.limit?.level !== from) return sort;
  return { ...sort, limit: { count: sort.limit.count, ...(to && { level: to }) } };
}

function replacePresentationDimension(view: Presentation, from: string, to?: string): Presentation {
  switch (view.type) {
    case "table":
      return view.columns
        ? {
            ...view,
            columns: view.columns.flatMap((axis) =>
              axis.kind !== "dimension" || axis.dimension !== from
                ? [axis]
                : to
                  ? [{ kind: "dimension" as const, dimension: to }]
                  : [],
            ),
          }
        : view;
    case "kpi":
      return view;
    case "pie":
      return { ...view, ...(view.x === from && { x: to }) };
    case "line":
      return { ...view, ...(view.groupBy === from && { groupBy: to }) };
    case "bar":
      return {
        ...view,
        ...(view.x === from && { x: to }),
        ...(view.groupBy === from && { groupBy: to }),
      };
  }
}

export function replaceDimension(
  draft: WorkbenchDraft,
  oldDimId: string,
  newDimId: string,
): WorkbenchDraft {
  if (oldDimId === newDimId) return draft;
  const current = draft.query.dimensions ?? [];
  if (!current.includes(oldDimId) || current.includes(newDimId)) return draft;
  const nextDimensions = current.map((id) => (id === oldDimId ? newDimId : id));
  const nextColumns = draft.query.columns.map((col) =>
    col.kind === "percent_of_total" && col.over_dimension === oldDimId
      ? { ...col, over_dimension: newDimId }
      : col,
  );
  return {
    ...draft,
    query: {
      ...draft.query,
      dimensions: nextDimensions,
      columns: nextColumns,
      sort: replaceSortDimension(draft.query.sort, oldDimId, newDimId),
    },
    presentation: replacePresentationDimension(draft.presentation, oldDimId, newDimId),
  };
}

export function removeDimension(draft: WorkbenchDraft, dimId: string): WorkbenchDraft {
  const current = draft.query.dimensions ?? [];
  if (!current.includes(dimId)) return draft;
  const nextDimensions = current.filter((id) => id !== dimId);
  const removedCols = new Set<string>(
    draft.query.columns
      .filter((col) => col.kind === "percent_of_total" && col.over_dimension === dimId)
      .map((col) => col.key),
  );
  let nextDraft: WorkbenchDraft = {
    ...draft,
    query: {
      ...draft.query,
      dimensions: nextDimensions.length > 0 ? nextDimensions : undefined,
      // 无分组时总计行与唯一结果行相同。
      summary: nextDimensions.length > 0 ? draft.query.summary : undefined,
      sort: replaceSortDimension(draft.query.sort, dimId),
    },
    presentation: replacePresentationDimension(draft.presentation, dimId),
  };
  for (const colKey of removedCols) {
    nextDraft = removeColumn(nextDraft, colKey);
  }
  return nextDraft;
}

export function setGlobalFilters(draft: WorkbenchDraft, filters: QueryFilter[]): WorkbenchDraft {
  return {
    ...draft,
    query: {
      ...draft.query,
      filters: filters.length > 0 ? filters : undefined,
    },
  };
}

export function addGlobalFilter(draft: WorkbenchDraft, filter: QueryFilter): WorkbenchDraft {
  return setGlobalFilters(draft, [...(draft.query.filters ?? []), filter]);
}
