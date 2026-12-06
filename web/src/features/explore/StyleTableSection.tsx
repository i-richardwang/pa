import { SERIES_COLORS, tableShadingDefaults } from "@pa/result-view";
import type {
  ChannelPool,
  Presentation,
  QueryResult,
  TablePresentationPlan,
  TableShadingPreferences,
  VisualPreferences,
} from "@pa/semantic";
import { ChevronDownIcon, ChevronUpIcon, EyeIcon, TableIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useMemo } from "react";
import {
  Button,
  Hint,
  InspectorRow,
  InspectorSection,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  SelectButton,
  SwitchField,
} from "#/ui/index";
import { GHOST_SELECT_TRIGGER, ROWS_CONTENT_CLASS, StyleSelectRow } from "./StyleSelectRow";
import { TableShadingSettings } from "./TableShadingSettings";

const SHADING_STYLE_ITEMS: Record<"none" | "values" | "colors", string> = {
  none: "不着色",
  values: "数值与颜色",
  colors: "仅颜色",
};

export function StyleTableSection({
  presentation,
  prefs,
  pool,
  tableDimensions,
  tablePlan,
  includeTotals,
  multiYearMonthly,
  result,
  titleOf,
  summarySwitch,
  onUpdatePresentation,
  onUpdatePrefs,
}: {
  presentation: Presentation;
  prefs: VisualPreferences;
  pool: ChannelPool;
  tableDimensions: readonly string[];
  tablePlan: TablePresentationPlan | null;
  includeTotals: boolean;
  multiYearMonthly: boolean;
  result?: QueryResult | null;
  titleOf: (key: string) => string;
  summarySwitch: React.ReactNode;
  onUpdatePresentation: (next: Presentation) => void;
  onUpdatePrefs: (patch: Partial<VisualPreferences>) => void;
}): React.ReactElement {
  const hasTime = pool.hasTime ?? false;
  const defaultMonthPivot =
    presentation.columns === undefined &&
    (tablePlan
      ? tablePlan.kind === "pivot" &&
        tablePlan.columnAxes.some((axis) => axis.kind === "time" && axis.level === "year")
      : multiYearMonthly);
  const planColumnAxes =
    tablePlan?.kind === "pivot"
      ? tablePlan.columnAxes.map((axis) => (axis.kind === "field" ? axis.column.key : axis.kind))
      : undefined;
  const tableColumns =
    presentation.columns ??
    planColumnAxes ??
    (hasTime && tableDimensions.length > 0 ? ["metrics", "time"] : ["metrics"]);
  const tableAxisCandidates = [
    ...(pool.measures.length > 0 ? ["metrics"] : []),
    ...(hasTime ? ["time"] : []),
    ...(!includeTotals ? tableDimensions : []),
  ];
  const remainingTableAxes = tableAxisCandidates.filter((axis) => !tableColumns.includes(axis));
  const rowAxes = [
    ...tableDimensions.filter((dim) => !tableColumns.includes(dim)),
    ...(hasTime && !tableColumns.includes("time") ? ["time"] : []),
  ];

  const tableAxisLabel = (axis: string) => {
    if (axis === "metrics") return "指标";
    if (axis === "time") return "期间";
    return titleOf(axis);
  };

  const updateTableColumns = (columns: string[] | undefined) => {
    onUpdatePresentation({
      ...presentation,
      type: "table",
      columns,
    });
  };

  const moveTableColumn = (axis: string, delta: -1 | 1) => {
    const idx = tableColumns.indexOf(axis);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= tableColumns.length) return;
    const next = [...tableColumns];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    updateTableColumns(next);
  };

  const addTableColumn = (axis: string) => {
    if (tableColumns.includes(axis)) return;
    const metricsIdx = tableColumns.indexOf("metrics");
    if (metricsIdx < 0) {
      updateTableColumns([...tableColumns, axis]);
      return;
    }
    const next = [...tableColumns];
    next.splice(axis === "time" ? metricsIdx + 1 : metricsIdx, 0, axis);
    updateTableColumns(next);
  };

  const removeTableColumn = (axis: string) => {
    if (axis === "metrics") return;
    updateTableColumns(tableColumns.filter((item) => item !== axis));
  };

  const tableShading = prefs.table_shading;
  const shadingStyle: "none" | "values" | "colors" = !tableShading
    ? "none"
    : tableShading.values === false
      ? "colors"
      : "values";

  const setTableShading = (next: TableShadingPreferences | undefined) => {
    onUpdatePrefs({ table_shading: next });
  };

  const patchShading = (patch: Partial<TableShadingPreferences>) => {
    setTableShading({
      palette: SERIES_COLORS[0],
      ...tableShading,
      ...patch,
    });
  };

  const shadingDefaults = useMemo(() => (result ? tableShadingDefaults(result) : null), [result]);

  return (
    <>
      <InspectorSection contentClassName={ROWS_CONTENT_CLASS} icon={<TableIcon />} title="表格布局">
        <InspectorRow indent label="行轴">
          {defaultMonthPivot ? "月份" : rowAxes.map(tableAxisLabel).join(" · ") || "无"}
        </InspectorRow>
        <InspectorRow indent label="列轴">
          <Popover>
            <PopoverTrigger
              render={
                <SelectButton
                  aria-label="表格列轴"
                  className={GHOST_SELECT_TRIGGER}
                  size="sm"
                  variant="ghost"
                >
                  {defaultMonthPivot
                    ? "指标 · 年份"
                    : tableColumns.map(tableAxisLabel).join(" · ") || "明细表"}
                </SelectButton>
              }
            />
            <PopoverPopup align="end" className="p-1.5" width="settings">
              <Hint className="px-2 py-1.5">
                从外到内决定交叉表列层次；未列入的维度自动留在行轴。
              </Hint>
              {presentation.columns?.length !== 0 ? (
                <InspectorRow label="使用明细表" onClick={() => updateTableColumns([])} />
              ) : null}
              {defaultMonthPivot ? (
                <InspectorRow label="年份" onClick={() => updateTableColumns(["metrics"])}>
                  改用完整期间作行轴
                </InspectorRow>
              ) : null}
              {presentation.columns !== undefined ? (
                <InspectorRow
                  label={multiYearMonthly ? "恢复按年份分列" : "恢复自动布局"}
                  onClick={() => updateTableColumns(undefined)}
                />
              ) : null}
              <div className="space-y-0.5">
                {tableColumns.map((axis, index) => (
                  <InspectorRow
                    actions={
                      <>
                        <Button
                          aria-label={`上移${tableAxisLabel(axis)}`}
                          className="text-pa-muted"
                          disabled={index === 0}
                          onClick={() => moveTableColumn(axis, -1)}
                          size="icon-xs"
                          variant="subtle"
                        >
                          <ChevronUpIcon />
                        </Button>
                        <Button
                          aria-label={`下移${tableAxisLabel(axis)}`}
                          className="text-pa-muted"
                          disabled={index === tableColumns.length - 1}
                          onClick={() => moveTableColumn(axis, 1)}
                          size="icon-xs"
                          variant="subtle"
                        >
                          <ChevronDownIcon />
                        </Button>
                        {axis === "metrics" ? (
                          <span aria-hidden="true" className="size-6 shrink-0" />
                        ) : (
                          <Button
                            aria-label={`将${tableAxisLabel(axis)}移到行轴`}
                            className="text-pa-muted"
                            onClick={() => removeTableColumn(axis)}
                            size="icon-xs"
                            variant="subtle"
                          >
                            <XIcon />
                          </Button>
                        )}
                      </>
                    }
                    key={axis}
                    label={tableAxisLabel(axis)}
                  />
                ))}
              </div>
              {remainingTableAxes.length > 0 ? (
                <PopupSection label="加入列轴">
                  {remainingTableAxes.map((axis) => (
                    <InspectorRow
                      key={axis}
                      label={tableAxisLabel(axis)}
                      onClick={() => addTableColumn(axis)}
                    />
                  ))}
                </PopupSection>
              ) : includeTotals && tableDimensions.length > 0 ? (
                <Hint className="px-2 py-1.5">开启总计时，业务维度只能在行轴。</Hint>
              ) : null}
            </PopoverPopup>
          </Popover>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection
        collapsible
        contentClassName={ROWS_CONTENT_CLASS}
        defaultExpanded
        icon={<EyeIcon />}
        title="显示与热力着色"
      >
        {summarySwitch}
        <StyleSelectRow
          items={SHADING_STYLE_ITEMS}
          label="热力着色"
          onValueChange={(value) => {
            if (value === "none") {
              setTableShading(undefined);
            } else {
              patchShading({ values: value === "values" ? undefined : false });
            }
          }}
          value={shadingStyle}
        />
        {tableShading ? (
          <>
            <InspectorRow indent label="配色与阈值">
              <TableShadingSettings
                defaults={shadingDefaults}
                onChange={patchShading}
                shading={tableShading}
              />
            </InspectorRow>
            <SwitchField
              checked={tableShading.values !== false}
              indent
              label="显示单元格数值"
              onCheckedChange={(checked) => patchShading({ values: checked ? undefined : false })}
            />
          </>
        ) : null}
      </InspectorSection>
    </>
  );
}
