import { queryRunTitle, DEFAULT_DRAFT_NAME, metricDisplayTitle } from "#/lib/query_history";
import type { CatalogDto, Presentation, ReportDto, SemanticQuery, TimeSpec } from "@pa/semantic";
import { removeColumn } from "./draft_columns";
import {
  type QueryColumn,
  type QueryFilter,
  wavesForMetrics,
  type WorkbenchDraft,
} from "./draft_types";

export function createEmptyDraft(options?: {
  metric?: string;
  dim?: string;
  catalog?: CatalogDto;
}): WorkbenchDraft {
  const catalog = options?.catalog;
  const columns: QueryColumn[] = [];
  let time: TimeSpec = { kind: "latest_month" };

  if (options?.metric) {
    const measure = catalog?.measures.find((item) => item.id === options.metric);
    columns.push({ kind: "metric", key: options.metric, metric: options.metric });
    if (measure && !measure.feasibility.calendar) {
      const waves = wavesForMetrics(catalog, [measure.id]);
      if (waves?.length) {
        time = { kind: "observation", selection: { kind: "latest" } };
      }
    }
  }

  const dimensions = options?.dim ? [options.dim] : undefined;
  const name = options?.metric ? metricDisplayTitle(catalog, options.metric) : DEFAULT_DRAFT_NAME;

  return {
    name,
    query: {
      ...(dimensions ? { dimensions } : {}),
      time,
      columns,
    },
    presentation: { type: "table" },
    visibility: "private",
    is_official: false,
  };
}

export function draftFromReport(report: ReportDto): WorkbenchDraft {
  return {
    name: report.name,
    query: report.query_ir,
    presentation: report.presentation,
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
    visibility: "private",
    is_official: false,
  };
}

function stripBusinessDimensionsFromPresentation(presentation: Presentation): Presentation {
  if (presentation.type !== "table" || !presentation.columns) return presentation;
  const kept = presentation.columns.filter((axis) => axis === "time" || axis === "metrics");
  return {
    ...presentation,
    columns: kept,
  };
}

export function setIncludeTotals(draft: WorkbenchDraft, enabled: boolean): WorkbenchDraft {
  const nextQuery: SemanticQuery = {
    ...draft.query,
    summary: enabled ? "grand_total" : undefined,
  };
  const nextPresentation = enabled
    ? stripBusinessDimensionsFromPresentation(draft.presentation)
    : draft.presentation;
  return {
    ...draft,
    query: nextQuery,
    presentation: nextPresentation,
  };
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
  };
}

export function clearDraftOrgFilter(draft: WorkbenchDraft): WorkbenchDraft {
  const { org_filter: _orgFilter, ...query } = draft.query;
  return { ...draft, query };
}

export function setDraftSort(draft: WorkbenchDraft, sort: SemanticQuery["sort"]): WorkbenchDraft {
  const nextSort =
    sort && sort.by !== "dimension" && sort.limit === undefined
      ? { ...sort, dimension: undefined }
      : sort;
  return {
    ...draft,
    query: {
      ...draft.query,
      sort: nextSort,
    },
  };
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
  const nextSort =
    draft.query.sort?.dimension === oldDimId
      ? { ...draft.query.sort, dimension: newDimId }
      : draft.query.sort;
  const nextPresentation: Presentation = {
    ...draft.presentation,
    ...(draft.presentation.x === oldDimId ? { x: newDimId } : {}),
    ...(draft.presentation.groupBy === oldDimId ? { groupBy: newDimId } : {}),
    ...(draft.presentation.columns
      ? {
          columns: draft.presentation.columns.map((axis) => (axis === oldDimId ? newDimId : axis)),
        }
      : {}),
  };
  return {
    ...draft,
    query: {
      ...draft.query,
      dimensions: nextDimensions,
      columns: nextColumns,
      sort: nextSort,
    },
    presentation: nextPresentation,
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
      sort:
        draft.query.sort?.dimension === dimId
          ? draft.query.sort.by === "dimension"
            ? undefined
            : { ...draft.query.sort, dimension: undefined }
          : draft.query.sort,
    },
    presentation: {
      ...draft.presentation,
      ...(draft.presentation.x === dimId ? { x: undefined } : {}),
      ...(draft.presentation.groupBy === dimId ? { groupBy: undefined } : {}),
      ...(draft.presentation.columns
        ? {
            columns: draft.presentation.columns.filter((axis) => axis !== dimId),
          }
        : {}),
    },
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

export function updateGlobalFilter(
  draft: WorkbenchDraft,
  index: number,
  filter: QueryFilter,
): WorkbenchDraft {
  const current = draft.query.filters ?? [];
  return setGlobalFilters(
    draft,
    current.map((item, at) => (at === index ? filter : item)),
  );
}
