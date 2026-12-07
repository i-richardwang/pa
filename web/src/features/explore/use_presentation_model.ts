import { dimensionDisplayTitle } from "#/lib/query_history";
import {
  type CatalogDto,
  deriveChannelPoolFromQuery,
  getPresentationCapabilities,
  inspectChartForm,
  isMonthlyYearPivotEligible,
  type Presentation,
  type PresentationType,
  type QueryResult,
  reconcilePresentation,
  resolvePresentationPlan,
  resolveTimeSpec,
  type VisualPreferences,
} from "@pa/semantic";
import { useMemo } from "react";
import { columnKeyTitle, setDraftPresentation, type WorkbenchDraft } from "./draft";

export const FORM_ORDER: readonly PresentationType[] = ["line", "bar", "kpi", "table", "pie"];

// 右栏各分区共用的呈现推导：通道候选、图型可用性、表格布局与偏好写回。
export function usePresentationModel({
  draft,
  catalog,
  result,
  onChange,
}: {
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  result: QueryResult | null | undefined;
  onChange: (next: WorkbenchDraft) => void;
}) {
  const presentation = draft.presentation;
  const prefs: VisualPreferences = presentation.preferences ?? {};
  const includeTotals = draft.query.summary === "grand_total";

  const capabilities = useMemo(
    () => (result ? getPresentationCapabilities(result, presentation) : null),
    [result, presentation],
  );
  const pool = useMemo(
    () =>
      capabilities?.candidates ??
      deriveChannelPoolFromQuery(draft.query, catalog, { viewType: presentation.type }),
    [capabilities, draft.query, catalog, presentation.type],
  );
  const tablePlan = useMemo(
    () =>
      result && presentation.type === "table"
        ? resolvePresentationPlan(result, presentation, includeTotals).table
        : null,
    [result, presentation, includeTotals],
  );
  const formOptions = useMemo(() => {
    const chartPool =
      !result && presentation.type === "table"
        ? deriveChannelPoolFromQuery(draft.query, catalog)
        : pool;
    return FORM_ORDER.map((form) => {
      const availability = result
        ? inspectChartForm(result, form === presentation.type ? presentation : form)
        : inspectChartForm(chartPool, form);
      return { form, reason: availability.enabled ? undefined : availability.reason };
    });
  }, [catalog, draft.query, pool, result, presentation]);
  const chartUnavailableReason =
    presentation.type === "table"
      ? undefined
      : formOptions.find(({ form }) => form === presentation.type)?.reason;
  // 图型本身画不出（与现有设置无关）；只是设置不兼容时仍可在选项里改回可画的设置。
  const chartFormBlocked = useMemo(
    () =>
      Boolean(chartUnavailableReason) &&
      (!result || !inspectChartForm(result, presentation.type).enabled),
    [chartUnavailableReason, result, presentation.type],
  );

  const multiYearMonthly = useMemo(() => {
    if (presentation.type !== "table" || pool.dimensions.length || !pool.measures.length)
      return false;
    if (result) return isMonthlyYearPivotEligible(result.metadata.buckets);
    if (draft.query.time.kind === "observation") return false;
    try {
      const resolved = resolveTimeSpec(draft.query.time, { as_of_month: catalog.as_of_month });
      return (
        resolved.kind === "calendar" &&
        isMonthlyYearPivotEligible([...resolved.buckets, ...(resolved.comparison ?? [])])
      );
    } catch {
      return false;
    }
  }, [presentation.type, pool, result, draft.query.time, catalog.as_of_month]);

  const titleOf = (key: string): string => {
    const fromResult = result?.columns.find((col) => col.key === key)?.title;
    if (fromResult) return fromResult;
    const fromQuery = draft.query.columns.find((col) => col.key === key);
    if (fromQuery) return columnKeyTitle(draft.query.columns, key, catalog);
    return dimensionDisplayTitle(catalog, key);
  };

  const updatePresentation = (next: Presentation) => {
    onChange(setDraftPresentation(draft, reconcilePresentation(next, pool, { includeTotals })));
  };

  const updatePrefs = (patch: Partial<VisualPreferences>) => {
    updatePresentation({ ...presentation, preferences: { ...prefs, ...patch } });
  };

  return {
    presentation,
    prefs,
    includeTotals,
    capabilities,
    pool,
    tablePlan,
    formOptions,
    chartUnavailableReason,
    chartFormBlocked,
    multiYearMonthly,
    titleOf,
    updatePresentation,
    updatePrefs,
  };
}

export type PresentationModel = ReturnType<typeof usePresentationModel>;
