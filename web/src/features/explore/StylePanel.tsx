import { dimensionDisplayTitle } from "#/lib/query_history";
import { chartTitles } from "@pa/result-view";
import {
  getPresentationCapabilities,
  resolvePresentationPlan,
  type Bucket,
  type CatalogDto,
  isMonthlyYearPivotEligible,
  type Presentation,
  type PresentationType,
  type QueryResult,
  resolveTimeSpec,
  type VisualPreferences,
} from "@pa/semantic";
import { ChartColumnIcon, ChartLineIcon, ChartPieIcon, HashIcon, TableIcon } from "lucide-react";
import type * as React from "react";
import { useMemo } from "react";
import {
  ChartTypeOption,
  ChartTypePicker,
  INSPECTOR_SECTION_CLASS,
  InspectorBody,
  SwitchField,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import {
  columnKeyTitle,
  deriveChannelPoolFromDraft,
  setDraftPresentation,
  setIncludeTotals,
  switchPresentationType,
  chartFormOption,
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
  onChange,
}: {
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  result?: QueryResult | null;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const presentation = draft.presentation;
  const prefs: VisualPreferences = presentation.preferences ?? {};
  const includeTotals = draft.query.summary === "grand_total";

  const capabilities = useMemo(
    () => (result ? getPresentationCapabilities(result, presentation) : null),
    [result, presentation],
  );
  const pool = capabilities?.candidates ?? deriveChannelPoolFromDraft(draft.query, catalog);
  const tablePlan = useMemo(
    () =>
      result && presentation.type === "table"
        ? resolvePresentationPlan(result, presentation, includeTotals).table
        : null,
    [result, presentation, includeTotals],
  );

  const titleOf = (key: string): string => {
    const fromResult = result?.columns.find((col) => col.key === key)?.title;
    if (fromResult) return fromResult;
    const fromQuery = draft.query.columns.find((col) => col.key === key);
    if (fromQuery) return columnKeyTitle(draft.query.columns, key, catalog);
    return dimensionDisplayTitle(catalog, key);
  };

  const updatePresentation = (next: Presentation) => {
    onChange(setDraftPresentation(draft, next));
  };

  const updatePrefs = (patch: Partial<VisualPreferences>) => {
    const merged: VisualPreferences = { ...prefs, ...patch };
    const cleaned: VisualPreferences = {
      ...(merged.series && Object.keys(merged.series).length > 0 ? { series: merged.series } : {}),
      ...(merged.value_labels ? { value_labels: merged.value_labels } : {}),
      ...(merged.table_shading ? { table_shading: merged.table_shading } : {}),
    };
    updatePresentation({
      ...presentation,
      ...(Object.keys(cleaned).length > 0 ? { preferences: cleaned } : { preferences: undefined }),
    });
  };

  const tableDimensions = result
    ? result.columns
        .filter((col) => col.role === "dimension" && !col.label_for)
        .map((col) => col.key)
    : (draft.query.dimensions ?? []);

  const calendarMonths = useMemo<readonly Bucket[]>(() => {
    if (result) return result.metadata.buckets;
    try {
      const resolved = resolveTimeSpec(draft.query.time, { as_of_month: catalog.as_of_month });
      if (resolved.kind !== "calendar") return [];
      return [
        ...resolved.buckets.map((bucket) => ({ ...bucket, kind: "primary" as const })),
        ...(resolved.comparison ?? []).map((bucket) => ({
          ...bucket,
          kind: "comparison" as const,
        })),
      ];
    } catch {
      return [];
    }
  }, [result, draft.query.time, catalog.as_of_month]);

  const multiYearMonthly =
    tableDimensions.length === 0 &&
    pool.measures.length > 0 &&
    isMonthlyYearPivotEligible(calendarMonths);

  const summarySwitch =
    pool.measures.length > 0 && tableDimensions.length > 0 ? (
      <SwitchField
        checked={includeTotals}
        indent
        label="显示总计"
        onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked))}
        tooltip="开启总计时将计算跨分组汇总行，表格列轴将自动锁定为仅支持期间与指标。"
      />
    ) : null;

  return (
    <InspectorBody face="settings">
      <section className={INSPECTOR_SECTION_CLASS}>
        <ChartTypePicker>
          {FORM_ORDER.map((form) => {
            const option = chartFormOption(form, pool, result);
            const label = chartTitles[form];
            return (
              <Tooltip disableHoverablePopup key={form}>
                <TooltipTrigger render={<span className="inline-flex flex-1" />}>
                  <ChartTypeOption
                    className="w-full"
                    disabled={!option.enabled}
                    icon={FORM_ICONS[form]}
                    label={label}
                    onClick={() => {
                      if (option.enabled && presentation.type !== form) {
                        updatePresentation(
                          switchPresentationType(presentation, form, option.channels),
                        );
                      }
                    }}
                    selected={presentation.type === form}
                  />
                </TooltipTrigger>
                <TooltipPopup>{option.enabled ? label : option.reason}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ChartTypePicker>
      </section>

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
          tableDimensions={tableDimensions}
          tablePlan={tablePlan}
          titleOf={titleOf}
        />
      ) : (
        <StyleChartSection
          capabilities={capabilities}
          onUpdatePrefs={updatePrefs}
          onUpdatePresentation={updatePresentation}
          pool={pool}
          prefs={prefs}
          presentation={presentation}
          summarySwitch={summarySwitch}
          titleOf={titleOf}
        />
      )}
    </InspectorBody>
  );
}
