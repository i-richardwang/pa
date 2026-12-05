import { channelPool, chartTitles } from "@pa/result-view";
import {
  availableChartTypes,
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
  dimensionDisplayTitle,
  setDraftPresentation,
  setIncludeTotals,
  switchPresentationType,
  unavailableChartTypeReason,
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

  const pool = useMemo(
    () => (result ? channelPool(result) : deriveChannelPoolFromDraft(draft.query, catalog)),
    [result, draft.query, catalog],
  );

  const availableTypes = useMemo(() => new Set(availableChartTypes(pool)), [pool]);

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
            const allowed = form === "table" || availableTypes.has(form);
            const reason = allowed ? undefined : unavailableChartTypeReason(form, pool);
            const label = chartTitles[form];
            return (
              <Tooltip disableHoverablePopup key={form}>
                <TooltipTrigger render={<span className="inline-flex flex-1" />}>
                  <ChartTypeOption
                    className="w-full"
                    disabled={!allowed}
                    icon={FORM_ICONS[form]}
                    label={label}
                    onClick={() =>
                      updatePresentation(
                        switchPresentationType(presentation, form, pool, includeTotals),
                      )
                    }
                    selected={presentation.type === form}
                  />
                </TooltipTrigger>
                <TooltipPopup>
                  {allowed ? label : (reason ?? `当前结果无法使用${label}`)}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </ChartTypePicker>
      </section>

      {presentation.type === "table" ? (
        <StyleTableSection
          includeTotals={includeTotals}
          onUpdatePrefs={updatePrefs}
          onUpdatePresentation={updatePresentation}
          pool={pool}
          prefs={prefs}
          presentation={presentation}
          result={result}
          summarySwitch={summarySwitch}
          tableDimensions={tableDimensions}
          titleOf={titleOf}
        />
      ) : (
        <StyleChartSection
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
