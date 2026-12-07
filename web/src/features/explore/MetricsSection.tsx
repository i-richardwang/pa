import { columnDisplayTitle } from "#/lib/query_history";
import { SERIES_COLORS } from "@pa/result-view";
import type { CatalogDto } from "@pa/semantic";
import {
  CalculatorIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  MinusIcon,
  PercentIcon,
} from "lucide-react";
import type * as React from "react";
import { useMemo } from "react";
import {
  Badge,
  Button,
  ColorPill,
  InspectorRow,
  InspectorSection,
  MetricIcon,
  Popover,
  POPUP_LIST_PADDING,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  PopupTitle,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from "#/ui/index";
import type { ChartSeriesModel } from "./chart_series";
import type { ColumnDialogState } from "./ColumnEditorDialog";
import { RowIconAction } from "./RowIconAction";
import {
  addMetricColumn,
  metricCandidateReason,
  type QueryColumn,
  removeColumn,
  reorderColumn,
  type WorkbenchDraft,
} from "./draft";
import { buildMeasureGroups, MemberPopover, type PickableMember } from "./MemberPicker";

const ADD_PERCENT_PICK_ID = "__add_percent_of_total__";
const ADD_CALC_PICK_ID = "__add_calc_column__";

const SERIES_FORM_LABELS: Record<"bar" | "line", string> = { bar: "柱形", line: "折线" };

function SeriesStylePopover({
  title,
  measureKey,
  series,
}: {
  title: string;
  measureKey: string;
  series: ChartSeriesModel;
}): React.ReactElement | null {
  const state = series.measure(measureKey);
  const cartesianType = series.cartesianType;
  if (!cartesianType) return null;
  const axis = state.onY2 ? "y2" : "y";
  const axisReason = !state.canMove
    ? "仅有 1 个显示指标时固定在左轴"
    : state.moved
      ? undefined
      : "目标数值轴已包含其他单位的指标";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={`系列样式：${title}`}
            size="icon-xs"
            title="系列样式"
            variant="tertiary-subtle"
          />
        }
      >
        <span
          aria-hidden="true"
          className="size-2.5 rounded-full"
          style={{ backgroundColor: state.color }}
        />
      </PopoverTrigger>
      <PopoverPopup align="end" className={POPUP_LIST_PADDING} width="medium">
        <PopupTitle>{title}</PopupTitle>
        <div className="flex flex-wrap gap-1.5 px-2 py-1 md:px-1.5">
          {SERIES_COLORS.map((option, index) => (
            <ColorPill
              aria-label={`${title} 颜色 ${index + 1}`}
              color={option}
              key={option}
              onClick={() => series.setSeriesPref(measureKey, { color: option })}
              selected={option === state.color}
            />
          ))}
        </div>
        <PopupSection label="系列形态">
          <div className="px-2 pb-1 md:px-1.5">
            <Select
              onValueChange={(next) => {
                if (next === "bar" || next === "line") {
                  series.setSeriesPref(measureKey, { form: next });
                }
              }}
              value={state.style.form ?? cartesianType}
            >
              <SelectTrigger aria-label="系列形态" size="sm">
                <SelectValue>{SERIES_FORM_LABELS[state.style.form ?? cartesianType]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(["bar", "line"] as const).map((form) => (
                  <SelectItem key={form} value={form}>
                    {SERIES_FORM_LABELS[form]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </PopupSection>
        <PopupSection blocked={axisReason} label="数值轴">
          <div className="px-2 pb-1 md:px-1.5">
            <ToggleGroup
              aria-label="数值轴"
              disabled={Boolean(axisReason)}
              grow
              onValueChange={([next]) => {
                if ((next === "y" || next === "y2") && next !== axis) {
                  series.selectChannels(state.moved);
                }
              }}
              size="small"
              value={[axis]}
            >
              <ToggleGroupItem value="y">左轴</ToggleGroupItem>
              <ToggleGroupItem value="y2">右轴</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </PopupSection>
      </PopoverPopup>
    </Popover>
  );
}

function columnBadges(col: QueryColumn): React.ReactNode[] {
  const badges: React.ReactNode[] = [];
  if (col.kind === "metric" && col.time) {
    badges.push(
      <Badge key="time">
        <ClockIcon aria-hidden="true" />
        独立期间
      </Badge>,
    );
  }
  if (col.kind === "metric" && col.filters?.length) {
    badges.push(<Badge key="filters">筛选 {col.filters.length}</Badge>);
  }
  if (col.kind === "percent_of_total") badges.push(<Badge key="pct">占比</Badge>);
  if (col.kind === "calc") badges.push(<Badge key="calc">计算</Badge>);
  return badges;
}

// 指标分区：添加指标、占比与计算列；行点击进入列编辑，图表可设置系列样式。
export function MetricsSection({
  catalog,
  draft,
  series,
  onChange,
  onOpenColumn,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  series: ChartSeriesModel | null;
  onChange: (next: WorkbenchDraft) => void;
  onOpenColumn: (state: NonNullable<ColumnDialogState>) => void;
}): React.ReactElement {
  const query = draft.query;
  const columns = query.columns;
  const dims = query.dimensions ?? [];

  const measureGroups = useMemo(
    () =>
      buildMeasureGroups(catalog, (metricId) => metricCandidateReason(catalog, query, metricId)),
    [catalog, query],
  );

  const metricExtras = useMemo(() => {
    const percentEligible = columns.some(
      (col) =>
        col.kind === "metric" &&
        catalog.measures.find((m) => m.id === col.metric)?.capabilities.percent_of_total,
    );
    const percentReason = !percentEligible
      ? "请先添加一个支持占比的指标"
      : dims.length === 0
        ? "请先添加一个分组维度"
        : undefined;
    const calcReason = columns.length === 0 ? "请先至少添加一个指标列" : undefined;
    const items: PickableMember[] = [
      {
        id: ADD_PERCENT_PICK_ID,
        kind: "measure",
        title: "分组占比",
        description: "按指定分组维度计算指标占比",
        groupLabel: "派生与计算",
        incompatible: Boolean(percentReason),
        ...(percentReason ? { incompatibleReason: percentReason } : {}),
        icon: <PercentIcon aria-hidden="true" className="size-5 shrink-0 md:size-4" />,
      },
      {
        id: ADD_CALC_PICK_ID,
        kind: "measure",
        title: "计算列",
        description: "基于已有列或常量计算四则运算与变化率",
        groupLabel: "派生与计算",
        incompatible: Boolean(calcReason),
        ...(calcReason ? { incompatibleReason: calcReason } : {}),
        icon: <CalculatorIcon aria-hidden="true" className="size-5 shrink-0 md:size-4" />,
      },
    ];
    return { label: "派生与计算", items };
  }, [catalog.measures, columns, dims.length]);

  return (
    <InspectorSection
      icon={<MetricIcon />}
      title="指标"
      trigger={(button) => (
        <MemberPopover
          extras={metricExtras}
          groups={measureGroups}
          onPick={(member) => {
            if (member.id === ADD_PERCENT_PICK_ID) onOpenColumn({ mode: "create_percent" });
            else if (member.id === ADD_CALC_PICK_ID) onOpenColumn({ mode: "create_calc" });
            else onChange(addMetricColumn(draft, member.id, catalog));
          }}
          placeholder="搜索指标或计算列"
          trigger={button}
        />
      )}
    >
      {columns.length > 0
        ? columns.map((col, index) => {
            const title = columnDisplayTitle(col, catalog);
            const badges = columnBadges(col);
            const styled =
              series?.canStyleSeries && series.measure(col.key).checked ? series : null;
            return (
              <InspectorRow
                actions={
                  <>
                    {styled ? (
                      <SeriesStylePopover measureKey={col.key} series={styled} title={title} />
                    ) : null}
                    <RowIconAction
                      disabled={index === 0}
                      icon={<ChevronUpIcon />}
                      label={`上移 ${title}`}
                      onClick={() => onChange(reorderColumn(draft, index, -1))}
                      tip="上移"
                    />
                    <RowIconAction
                      disabled={index === columns.length - 1}
                      icon={<ChevronDownIcon />}
                      label={`下移 ${title}`}
                      onClick={() => onChange(reorderColumn(draft, index, 1))}
                      tip="下移"
                    />
                    <RowIconAction
                      icon={<MinusIcon />}
                      label={`移除 ${title}`}
                      onClick={() => onChange(removeColumn(draft, col.key))}
                      tip="移除"
                    />
                  </>
                }
                actionLabel={`编辑 ${title}`}
                key={col.key}
                label={title}
                onClick={() => onOpenColumn({ mode: "edit", columnKey: col.key })}
              >
                {badges.length > 0 ? (
                  <span className="flex flex-wrap justify-end gap-1">{badges}</span>
                ) : null}
              </InspectorRow>
            );
          })
        : undefined}
    </InspectorSection>
  );
}
