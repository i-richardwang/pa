import { cn } from "#/lib/cn";
import { dimensionDisplayTitle } from "#/lib/query_history";
import { chartTitles } from "@pa/result-view";
import {
  reconcilePresentation,
  inspectChartForm,
  getPresentationCapabilities,
  deriveChannelPoolFromQuery,
  isMonthlyYearPivotEligible,
  resolvePresentationPlan,
  resolveTimeSpec,
  type CatalogDto,
  type Presentation,
  type PresentationType,
  type QueryResult,
  type VisualPreferences,
} from "@pa/semantic";
import { ChartColumnIcon, ChartLineIcon, ChartPieIcon, HashIcon, TableIcon } from "lucide-react";
import type * as React from "react";
import { useMemo } from "react";
import {
  Button,
  Hint,
  INSPECTOR_SECTION_CLASS,
  InspectorBody,
  SwitchField,
  Tooltip,
  ToggleGroup,
  ToggleGroupItem,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import {
  columnKeyTitle,
  setDraftPresentation,
  setIncludeTotals,
  switchPresentationType,
  type WorkbenchDraft,
} from "./draft";
import { StyleChartSection } from "./StyleChartSection";
import { StyleTableSection } from "./StyleTableSection";

const FORM_ORDER: readonly PresentationType[] = ["line", "bar", "kpi", "table", "pie"];

const FORM_ICONS: Record<PresentationType, React.ReactNode> = {
  line: <ChartLineIcon />,
  bar: <ChartColumnIcon />,
  kpi: <HashIcon />,
  table: <TableIcon />,
  pie: <ChartPieIcon />,
};

export function StylePanel({
  draft,
  catalog,
  result,
  rankLayout,
  onChange,
}: {
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  result?: QueryResult | null;
  rankLayout?: boolean;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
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

  const summarySwitch =
    pool.measures.length > 0 && draft.query.dimensions?.length ? (
      <SwitchField
        checked={includeTotals}
        label="显示总计"
        onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked, catalog))}
        tooltip="变更后需重新运行查询"
      />
    ) : null;

  return (
    <InspectorBody face="settings">
      <section className={cn(INSPECTOR_SECTION_CLASS, "p-3! pt-0!")}>
        <ToggleGroup
          aria-label="图表类型"
          grow
          onValueChange={([form]) => {
            const next = formOptions.find((option) => option.form === form)?.form;
            if (next && next !== presentation.type) {
              onChange(
                setDraftPresentation(draft, switchPresentationType(presentation, next, pool)),
              );
            }
          }}
          value={[chartUnavailableReason ? "table" : presentation.type]}
        >
          {formOptions.map(({ form, reason }) => {
            const label = chartTitles[form];
            return (
              <Tooltip disableHoverablePopup key={form}>
                <TooltipTrigger render={<span className="flex flex-1 basis-0" />}>
                  <ToggleGroupItem
                    aria-label={label}
                    className="[&_svg]:size-4"
                    disabled={Boolean(reason)}
                    value={form}
                  >
                    {FORM_ICONS[form]}
                  </ToggleGroupItem>
                </TooltipTrigger>
                <TooltipPopup>{reason ?? label}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </section>

      {chartUnavailableReason ? (
        <section className={INSPECTOR_SECTION_CLASS}>
          <div className="flex flex-col gap-2 rounded-md border border-trans-10 bg-trans-2 p-3">
            <p className="font-book text-primary text-2xs">
              原设「{chartTitles[presentation.type]}」暂不适用于当前结果
            </p>
            <Hint>{chartUnavailableReason}</Hint>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <Button
                onClick={() => updatePresentation({ type: "table" })}
                size="xs"
                variant="secondary"
              >
                采用表格设置
              </Button>
            </div>
          </div>
        </section>
      ) : null}
      {presentation.type === "table" ? (
        <StyleTableSection
          includeTotals={includeTotals}
          multiYearMonthly={multiYearMonthly}
          onUpdatePrefs={updatePrefs}
          onUpdatePresentation={updatePresentation}
          pool={pool}
          prefs={prefs}
          presentation={presentation}
          result={result}
          summarySwitch={summarySwitch}
          tablePlan={tablePlan}
          titleOf={titleOf}
        />
      ) : !chartUnavailableReason || capabilities?.chart ? (
        <StyleChartSection
          capabilities={capabilities}
          result={result}
          rankLayout={rankLayout}
          onUpdatePrefs={updatePrefs}
          onUpdatePresentation={updatePresentation}
          pool={pool}
          prefs={prefs}
          presentation={presentation}
          titleOf={titleOf}
        />
      ) : null}
    </InspectorBody>
  );
}
