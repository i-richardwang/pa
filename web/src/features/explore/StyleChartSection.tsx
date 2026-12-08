import { SERIES_COLORS, seriesColorAt } from "@pa/result-view";
import {
  assignChannels,
  barOrientationLockedReason,
  chartLayout,
  isVerticalBarChart,
  splitCandidates,
  inspectChartForm,
  type QueryResult,
  type ChannelPool,
  type Presentation,
  type PresentationCapabilities,
  type SeriesPreferences,
  type VisualPreferences,
} from "@pa/semantic";
import {
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  ChartColumnIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  LayersIcon,
} from "lucide-react";
import type * as React from "react";
import { useId, useState } from "react";
import {
  Button,
  Checkbox,
  ColorPill,
  InspectorRow,
  InspectorSection,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SwitchField,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { GHOST_SELECT_TRIGGER, ROWS_CONTENT_CLASS, StyleSelectRow } from "./StyleSelectRow";

const SERIES_FORM_ITEMS: Record<"bar" | "line", string> = {
  bar: "柱形",
  line: "折线",
};

const VALUE_LABEL_ITEMS: Record<"none" | "main" | "all", string> = {
  none: "不显示",
  main: "仅主系列",
  all: "全部显示",
};

const SPLIT_VALUE_LABEL_ITEMS: Record<"none" | "all", string> = {
  none: "不显示",
  all: "全部显示",
};

function DimensionChannelRow({
  label,
  options,
  value,
  titleOf,
  onChange,
}: {
  label: string;
  options: readonly string[];
  value?: string;
  titleOf: (key: string) => string;
  onChange: (value: string) => void;
}) {
  const selected = value ?? options[0];
  return (
    <InspectorRow indent label={label}>
      {options.length === 1 ? (
        titleOf(selected)
      ) : (
        <Select
          value={selected}
          onValueChange={(next) => {
            if (next !== null) onChange(next);
          }}
        >
          <SelectTrigger
            aria-label={label}
            className={GHOST_SELECT_TRIGGER}
            size="sm"
            variant="ghost"
          >
            <SelectValue>{titleOf(selected)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {options.map((key) => (
              <SelectItem key={key} value={key}>
                {titleOf(key)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
    </InspectorRow>
  );
}

export function StyleChartSection({
  capabilities,
  rankLayout,
  result,
  presentation,
  prefs,
  pool,
  titleOf,
  onUpdatePresentation,
  onUpdatePrefs,
}: {
  capabilities: PresentationCapabilities | null;
  rankLayout?: boolean;
  result?: QueryResult | null;
  presentation: Presentation;
  prefs: VisualPreferences;
  pool: ChannelPool;
  titleOf: (key: string) => string;
  onUpdatePresentation: (next: Presentation) => void;
  onUpdatePrefs: (patch: Partial<VisualPreferences>) => void;
}): React.ReactElement | null {
  const [expandedSeries, setExpandedSeries] = useState<string | null>(null);
  const fieldId = useId();

  const chart = capabilities?.chart ?? null;
  const cartesian = chart?.type === "line" || chart?.type === "bar" ? chart : null;
  const type = presentation.type;
  if (type === "table") return null;
  const channels = chart?.channels ?? assignChannels(type, pool, presentation);
  const activeX = channels?.x;
  const activeGroupBy = channels?.groupBy;
  const cartesianType = type === "line" || type === "bar" ? type : null;
  const { timeAxis, singleMeasure, canStyleSeries } = chart ?? chartLayout(type, pool);
  const splitOptions = cartesianType ? splitCandidates(cartesianType, pool) : [];
  const currentY = channels?.y ?? [];
  const currentY2 = channels?.y2 ?? [];
  const activeMeasures = [...currentY, ...currentY2];
  const activeIntent = { ...presentation, ...channels };
  const direction =
    (cartesian?.vertical ?? isVerticalBarChart(activeIntent, prefs, pool.timeShape))
      ? "vertical"
      : "horizontal";
  const orientationLockedReason =
    cartesian?.orientationLockedReason ??
    barOrientationLockedReason(activeIntent, prefs, pool.timeShape);

  const canSelectCategoryX =
    !timeAxis &&
    (presentation.type === "bar" || presentation.type === "pie") &&
    pool.dimensions.length > 0;

  const assignAxes = (y: string[], y2: string[]) =>
    y.length ? assignChannels(type, pool, { ...presentation, y, y2 }) : null;

  const toggledChannels = (key: string) => {
    if (singleMeasure) return assignAxes([key], []);
    if (currentY.includes(key)) {
      const left = currentY.filter((item) => item !== key);
      return left.length ? assignAxes(left, currentY2) : assignAxes(currentY2, []);
    }
    if (currentY2.includes(key))
      return assignAxes(
        currentY,
        currentY2.filter((item) => item !== key),
      );
    return (
      assignAxes([...currentY, key], currentY2) ??
      (canStyleSeries ? assignAxes(currentY, [...currentY2, key]) : null)
    );
  };

  const selectChannels = (next: ReturnType<typeof assignAxes>) => {
    if (next) onUpdatePresentation({ ...presentation, y: next.y, y2: next.y2 });
  };

  const setSeriesPref = (key: string, patch: SeriesPreferences) =>
    onUpdatePrefs({ series: { ...prefs.series, [key]: { ...prefs.series?.[key], ...patch } } });

  const measureRows = pool.measures.map((measureKey) => {
    const onY = currentY.includes(measureKey);
    const onY2 = currentY2.includes(measureKey);
    const checked = onY || onY2;
    const style = prefs.series?.[measureKey] ?? {};

    const isOpen = cartesianType && canStyleSeries && checked && expandedSeries === measureKey;
    const title = titleOf(measureKey);
    const color = style.color?.toLowerCase() ?? seriesColorAt(activeMeasures.indexOf(measureKey));
    const controlId = `${fieldId}-${measureKey}`;
    const next = toggledChannels(measureKey);
    const disabledReason = next
      ? undefined
      : checked
        ? "至少保留 1 个显示指标"
        : type === "pie"
          ? "饼图仅支持可加总的数量类指标"
          : "双轴最多同时展示 2 种不同单位的指标";
    const showMoveButton = canStyleSeries && checked && (onY2 || currentY.length > 1);
    const moved = !showMoveButton
      ? null
      : onY2
        ? assignAxes(
            [...currentY, measureKey],
            currentY2.filter((k) => k !== measureKey),
          )
        : assignAxes(
            currentY.filter((k) => k !== measureKey),
            [...currentY2, measureKey],
          );

    const controlNode = singleMeasure ? (
      <Radio disabled={!next} id={controlId} value={measureKey} />
    ) : (
      <Checkbox
        checked={checked}
        disabled={!next}
        id={controlId}
        onCheckedChange={() => selectChannels(next)}
      />
    );

    const controlWithTooltip = disabledReason ? (
      <Tooltip disableHoverablePopup>
        <TooltipTrigger render={<span className="inline-flex" />}>{controlNode}</TooltipTrigger>
        <TooltipPopup>{disabledReason}</TooltipPopup>
      </Tooltip>
    ) : (
      controlNode
    );

    return (
      <div key={measureKey}>
        <InspectorRow
          actions={
            canStyleSeries && checked ? (
              <>
                {showMoveButton ? (
                  <Tooltip disableHoverablePopup>
                    <TooltipTrigger render={<span className="inline-flex" />}>
                      <Button
                        aria-label={onY2 ? "移至主轴" : "移至次轴"}
                        className="text-secondary"
                        disabled={!moved}
                        onClick={() => selectChannels(moved)}
                        size="icon-xs"
                        variant="subtle"
                      >
                        {onY2 ? <ArrowLeftToLineIcon /> : <ArrowRightToLineIcon />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipPopup>
                      {moved
                        ? onY2
                          ? "移至左轴（Y）"
                          : "移至右轴（Y2）"
                        : "目标数值轴已包含其他单位的指标"}
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
                <Button
                  aria-label={isOpen ? "收起系列样式" : "展开系列样式"}
                  aria-expanded={Boolean(isOpen)}
                  className="text-secondary"
                  onClick={() => setExpandedSeries(isOpen ? null : measureKey)}
                  size="icon-xs"
                  variant="subtle"
                >
                  {isOpen ? <ChevronUpIcon /> : <ChevronDownIcon />}
                </Button>
              </>
            ) : undefined
          }
          icon={controlWithTooltip}
          label={
            <label
              className={
                !next
                  ? "cursor-not-allowed text-trans-20"
                  : checked
                    ? "cursor-pointer font-book text-primary"
                    : "cursor-pointer text-gray-stronger"
              }
              htmlFor={controlId}
            >
              {title}
            </label>
          }
        >
          {checked && canStyleSeries ? (
            <span className="text-tertiary text-2xs">{onY2 ? "右轴" : "左轴"}</span>
          ) : null}
        </InspectorRow>

        {isOpen ? (
          <>
            <InspectorRow indent label="系列颜色">
              <span className="flex flex-wrap justify-end gap-1">
                {SERIES_COLORS.map((option, colorIdx) => (
                  <ColorPill
                    aria-label={`${title} 颜色 ${colorIdx + 1}`}
                    color={option}
                    key={option}
                    onClick={() => setSeriesPref(measureKey, { color: option })}
                    selected={option === color}
                  />
                ))}
              </span>
            </InspectorRow>
            <StyleSelectRow
              items={SERIES_FORM_ITEMS}
              label="系列形态"
              onValueChange={(form) => setSeriesPref(measureKey, { form })}
              value={style.form ?? cartesianType}
            />
          </>
        ) : null}
      </div>
    );
  });

  return (
    <>
      {canSelectCategoryX || splitOptions.length > 0 ? (
        <InspectorSection
          contentClassName={ROWS_CONTENT_CLASS}
          icon={<LayersIcon />}
          title="维度通道"
        >
          {canSelectCategoryX && (
            <DimensionChannelRow
              label="分类轴（X）"
              options={pool.dimensions}
              value={activeX}
              titleOf={titleOf}
              onChange={(x) =>
                onUpdatePresentation({
                  ...presentation,
                  x,
                  groupBy: x === activeGroupBy ? activeX : activeGroupBy,
                })
              }
            />
          )}
          {splitOptions.length > 0 && (
            <DimensionChannelRow
              label="拆分系列"
              options={splitOptions}
              value={activeGroupBy}
              titleOf={titleOf}
              onChange={(groupBy) =>
                onUpdatePresentation({
                  ...presentation,
                  groupBy,
                  x: groupBy === activeX ? activeGroupBy : activeX,
                })
              }
            />
          )}
        </InspectorSection>
      ) : null}

      <InspectorSection
        contentClassName={ROWS_CONTENT_CLASS}
        icon={<ChartColumnIcon />}
        title={canStyleSeries ? "指标与系列样式" : "显示指标"}
      >
        {singleMeasure ? (
          <RadioGroup
            aria-label="选择显示指标"
            onValueChange={(value) => selectChannels(toggledChannels(value))}
            value={currentY[0] ?? ""}
          >
            {measureRows}
          </RadioGroup>
        ) : (
          measureRows
        )}
      </InspectorSection>

      {cartesianType !== null ? (
        <InspectorSection
          collapsible
          contentClassName={ROWS_CONTENT_CLASS}
          defaultExpanded
          icon={<EyeIcon />}
          title="显示"
        >
          {presentation.type === "bar" && (
            <InspectorRow indent label="方向" blocked={orientationLockedReason}>
              <ToggleGroup
                aria-label="柱图方向"
                columns={2}
                disabled={Boolean(orientationLockedReason)}
                value={[direction]}
                onValueChange={([next]) => {
                  if ((next === "horizontal" || next === "vertical") && next !== direction) {
                    onUpdatePresentation({ ...presentation, orientation: next });
                  }
                }}
              >
                {(["horizontal", "vertical"] as const).map((orientation) => {
                  const availability =
                    result && inspectChartForm(result, { ...presentation, orientation });
                  const reason =
                    (orientation === "horizontal" && orientationLockedReason) ||
                    (availability && !availability.enabled ? availability.reason : undefined);
                  const label = orientation === "horizontal" ? "横向" : "纵向";
                  return (
                    <Tooltip key={orientation} disabled={!reason}>
                      <TooltipTrigger render={<span className="flex" />}>
                        <ToggleGroupItem
                          className="h-7 w-full px-2 text-2xs"
                          value={orientation}
                          disabled={Boolean(reason)}
                          aria-description={reason || undefined}
                        >
                          {label}
                        </ToggleGroupItem>
                      </TooltipTrigger>
                      <TooltipPopup>{reason}</TooltipPopup>
                    </Tooltip>
                  );
                })}
              </ToggleGroup>
            </InspectorRow>
          )}
          {type === "bar" && !cartesian?.overlay && (cartesian || presentation.stack) ? (
            <SwitchField
              blocked={presentation.stack ? undefined : cartesian?.stackUnavailableReason}
              checked={presentation.stack === true}
              indent
              label="堆叠显示"
              tooltip={presentation.stack ? cartesian?.stackUnavailableReason : undefined}
              onCheckedChange={(checked) =>
                onUpdatePresentation({ ...presentation, stack: checked || undefined })
              }
            />
          ) : null}

          {!rankLayout &&
            (activeGroupBy ? (
              <StyleSelectRow
                items={SPLIT_VALUE_LABEL_ITEMS}
                label="数值标签"
                onValueChange={(next) =>
                  onUpdatePrefs({
                    value_labels: next === "none" ? undefined : next,
                  })
                }
                value={prefs.value_labels ? "all" : "none"}
              />
            ) : (
              <StyleSelectRow
                items={VALUE_LABEL_ITEMS}
                label="数值标签"
                onValueChange={(next) =>
                  onUpdatePrefs({
                    value_labels: next === "none" ? undefined : next,
                  })
                }
                value={prefs.value_labels ?? "none"}
              />
            ))}
        </InspectorSection>
      ) : null}
    </>
  );
}
