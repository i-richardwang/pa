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
  ChartTypeOption,
  ChartTypePicker,
  Hint,
  INSPECTOR_SECTION_CLASS,
  InspectorBody,
  SwitchField,
  Tooltip,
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
        indent
        label="显示总计"
        onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked, catalog))}
        tooltip="开启总计时将计算跨分组汇总行，表格列轴将自动锁定为仅支持期间与指标；变更后需重新运行查询。"
      />
    ) : null;

  return (
    <InspectorBody face="settings">
      <section className={INSPECTOR_SECTION_CLASS}>
        <ChartTypePicker>
          {formOptions.map(({ form, reason }) => {
            const label = chartTitles[form];
            const selected = chartUnavailableReason ? form === "table" : presentation.type === form;
            return (
              <Tooltip disableHoverablePopup key={form}>
                <TooltipTrigger render={<span className="inline-flex flex-1" />}>
                  <ChartTypeOption
                    className="w-full"
                    disabled={Boolean(reason)}
                    icon={FORM_ICONS[form]}
                    label={label}
                    onClick={() => {
                      if (presentation.type !== form) {
                        onChange(
                          setDraftPresentation(
                            draft,
                            switchPresentationType(presentation, form, pool),
                          ),
                        );
                      }
                    }}
                    selected={selected}
                  />
                </TooltipTrigger>
                <TooltipPopup>{reason ?? label}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ChartTypePicker>
      </section>

      {chartUnavailableReason ? (
        <section className={INSPECTOR_SECTION_CLASS}>
          <div className="flex flex-col gap-2 rounded-md border border-pa-line bg-pa-wash p-3">
            <p className="font-medium text-pa-fg text-xs">
              原设「{chartTitles[presentation.type]}」暂不适用于当前结果
            </p>
            <Hint>{chartUnavailableReason}</Hint>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <Button
                onClick={() => updatePresentation({ type: "table" })}
                size="compact"
                variant="default"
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
