import { SERIES_COLORS } from "@pa/result-view";
import {
  assignChannels,
  defaultSeriesMark,
  type PresentationCapabilities,
  type ChannelPool,
  type Presentation,
  type SeriesPreferences,
  splitCandidates,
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
  Hint,
  InspectorRow,
  InspectorSection,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SwitchField,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { GHOST_SELECT_TRIGGER, ROWS_CONTENT_CLASS, StyleSelectRow } from "./StyleSelectRow";

const SERIES_FORM_ITEMS: Record<"bar" | "line", string> = {
  bar: "柱形",
  line: "折线",
};

export function StyleChartSection({
  capabilities,
  presentation,
  prefs,
  pool,
  titleOf,
  summarySwitch,
  onUpdatePresentation,
  onUpdatePrefs,
}: {
  capabilities: PresentationCapabilities | null;
  presentation: Presentation;
  prefs: VisualPreferences;
  pool: ChannelPool;
  titleOf: (key: string) => string;
  summarySwitch: React.ReactNode;
  onUpdatePresentation: (next: Presentation) => void;
  onUpdatePrefs: (patch: Partial<VisualPreferences>) => void;
}): React.ReactElement {
  const [expandedSeries, setExpandedSeries] = useState<string | null>(null);
  const fieldId = useId();

  const chart = capabilities?.chart;
  const cartesian = chart?.type === "line" || chart?.type === "bar" ? chart : null;
  const channels = capabilities
    ? chart?.channels
    : presentation.type === "table"
      ? null
      : assignChannels(presentation.type, pool, presentation);
  const activeGroupBy = channels?.groupBy;
  const cartesianType =
    presentation.type === "line" || presentation.type === "bar" ? presentation.type : null;
  const splitOptions = cartesianType ? splitCandidates(cartesianType, pool) : [];
  const canClearGroupBy =
    cartesianType !== null &&
    assignChannels(cartesianType, pool, { ...presentation, groupBy: undefined }) !== null;
  const canStyleSeries = cartesianType !== null && !activeGroupBy;
  const dualAxisPossible = canStyleSeries;

  const currentY = channels?.y ?? [];
  const currentY2 = channels?.y2 ?? [];
  const dual = currentY2.length > 0;
  const canStack = cartesian?.type === "bar" && !cartesian.stackUnavailableReason;

  const toggleMeasureOnY = (measureKey: string) => {
    if (presentation.type === "table") return;
    if (presentation.type === "pie" && !pool.additive?.[measureKey]) return;
    if (presentation.type === "pie" || activeGroupBy) {
      onUpdatePresentation({ ...presentation, y: [measureKey], y2: undefined });
      return;
    }
    const onY = currentY.includes(measureKey);
    const onY2 = currentY2.includes(measureKey);
    if (onY) {
      if (currentY.length <= 1 && currentY2.length === 0) return;
      const nextY = currentY.filter((k) => k !== measureKey);
      if (nextY.length === 0 && currentY2.length > 0) {
        onUpdatePresentation({ ...presentation, y: currentY2, y2: undefined });
      } else {
        onUpdatePresentation({
          ...presentation,
          y: nextY,
          y2: currentY2.length ? currentY2 : undefined,
        });
      }
      return;
    }
    if (onY2) {
      const nextY2 = currentY2.filter((k) => k !== measureKey);
      onUpdatePresentation({
        ...presentation,
        y: currentY,
        y2: nextY2.length ? nextY2 : undefined,
      });
      return;
    }
    const nextY = [...currentY, measureKey];
    const assigned = assignChannels(presentation.type, pool, {
      ...presentation,
      y: nextY,
      y2: currentY2.length ? currentY2 : undefined,
    });
    if (assigned) {
      onUpdatePresentation({ ...presentation, y: assigned.y, y2: assigned.y2 });
    } else if (dualAxisPossible) {
      const tryY2 = assignChannels(presentation.type, pool, {
        ...presentation,
        y: currentY,
        y2: [...currentY2, measureKey],
      });
      if (tryY2) onUpdatePresentation({ ...presentation, y: tryY2.y, y2: tryY2.y2 });
    }
  };

  const moveMeasureAxis = (measureKey: string, targetAxis: 0 | 1) => {
    if (presentation.type !== "line" && presentation.type !== "bar") return;
    const nextY = currentY.filter((k) => k !== measureKey);
    const nextY2 = currentY2.filter((k) => k !== measureKey);
    if (targetAxis === 0) nextY.push(measureKey);
    else nextY2.push(measureKey);
    if (nextY.length === 0) return;
    const assigned = assignChannels(presentation.type, pool, {
      ...presentation,
      y: nextY,
      y2: nextY2.length ? nextY2 : undefined,
    });
    if (assigned) {
      onUpdatePresentation({
        ...presentation,
        y: assigned.y,
        y2: assigned.y2,
      });
    }
  };

  const setSeriesPref = (measureKey: string, patch: Partial<SeriesPreferences>) => {
    const existing = prefs.series?.[measureKey] ?? {};
    const nextEntry: SeriesPreferences = { ...existing, ...patch };
    onUpdatePrefs({
      series: {
        ...prefs.series,
        [measureKey]: nextEntry,
      },
    });
  };

  return (
    <>
      {(presentation.type === "bar" ||
        presentation.type === "pie" ||
        (presentation.type === "line" && splitOptions.length > 0)) && (
        <InspectorSection
          contentClassName={ROWS_CONTENT_CLASS}
          icon={<LayersIcon />}
          title="维度通道"
        >
          {(presentation.type === "bar" || presentation.type === "pie") &&
          pool.dimensions.length > 0 ? (
            <InspectorRow indent label="分类轴（X）">
              <Select
                onValueChange={(next) => {
                  if (typeof next !== "string" || !next) return;
                  onUpdatePresentation({
                    ...presentation,
                    x: next,
                    groupBy: presentation.groupBy === next ? undefined : presentation.groupBy,
                  });
                }}
                value={channels?.x ?? pool.dimensions[0]}
              >
                <SelectTrigger
                  aria-label="分类轴"
                  className={GHOST_SELECT_TRIGGER}
                  size="sm"
                  variant="ghost"
                >
                  <SelectValue>{titleOf(channels?.x ?? pool.dimensions[0])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {pool.dimensions.map((dim) => (
                    <SelectItem key={dim} value={dim}>
                      {titleOf(dim)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </InspectorRow>
          ) : null}

          {(presentation.type === "bar" || presentation.type === "line") &&
          splitOptions.length > 0 ? (
            <InspectorRow indent label="拆分系列">
              <Select
                onValueChange={(next) => {
                  if (typeof next !== "string") return;
                  const nextGroupBy = next === "__none__" ? undefined : next;
                  const nextPrefs: VisualPreferences | undefined = nextGroupBy
                    ? {
                        ...(prefs.value_labels === "main"
                          ? { value_labels: "all" }
                          : prefs.value_labels
                            ? { value_labels: prefs.value_labels }
                            : {}),
                      }
                    : presentation.preferences;
                  onUpdatePresentation({
                    ...presentation,
                    groupBy: nextGroupBy,
                    ...(nextGroupBy ? { y: currentY.slice(0, 1), y2: undefined } : {}),
                    preferences:
                      nextPrefs && Object.keys(nextPrefs).length > 0 ? nextPrefs : undefined,
                  });
                }}
                value={activeGroupBy ?? "__none__"}
              >
                <SelectTrigger
                  aria-label="拆分系列"
                  className={GHOST_SELECT_TRIGGER}
                  size="sm"
                  variant="ghost"
                >
                  <SelectValue>{activeGroupBy ? titleOf(activeGroupBy) : "不拆分"}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {canClearGroupBy ? <SelectItem value="__none__">不拆分</SelectItem> : null}
                  {splitOptions.map((dim) => (
                    <SelectItem key={dim} value={dim}>
                      {titleOf(dim)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </InspectorRow>
          ) : null}
        </InspectorSection>
      )}

      <InspectorSection
        contentClassName={ROWS_CONTENT_CLASS}
        icon={<ChartColumnIcon />}
        title="指标与系列样式"
      >
        {pool.measures.map((measureKey, index) => {
          const onY = currentY.includes(measureKey);
          const onY2 = currentY2.includes(measureKey);
          const checked = onY || onY2;
          const style = prefs.series?.[measureKey] ?? {};
          const color = style.color ?? SERIES_COLORS[index % SERIES_COLORS.length];
          const isOpen = canStyleSeries && checked && expandedSeries === measureKey;
          const controlId = `${fieldId}-${measureKey}`;
          const canMoveAxis = dualAxisPossible && checked && (onY2 || currentY.length > 1);

          return (
            <div key={measureKey}>
              <InspectorRow
                actions={
                  canStyleSeries && checked ? (
                    <>
                      {canMoveAxis ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                aria-label={onY2 ? "移至主轴" : "移至次轴"}
                                className="text-pa-muted"
                                onClick={() => moveMeasureAxis(measureKey, onY2 ? 0 : 1)}
                                size="icon-xs"
                                variant="subtle"
                              />
                            }
                          >
                            {onY2 ? <ArrowLeftToLineIcon /> : <ArrowRightToLineIcon />}
                          </TooltipTrigger>
                          <TooltipPopup>{onY2 ? "移至左轴（Y）" : "移至右轴（Y2）"}</TooltipPopup>
                        </Tooltip>
                      ) : null}
                      <Button
                        aria-label={isOpen ? "收起系列样式" : "展开系列样式"}
                        className="text-pa-muted"
                        onClick={() => setExpandedSeries(isOpen ? null : measureKey)}
                        size="icon-xs"
                        variant="subtle"
                      >
                        {isOpen ? <ChevronUpIcon /> : <ChevronDownIcon />}
                      </Button>
                    </>
                  ) : undefined
                }
                icon={
                  <Checkbox
                    checked={checked}
                    disabled={presentation.type === "pie" && !pool.additive?.[measureKey]}
                    id={controlId}
                    onCheckedChange={() => toggleMeasureOnY(measureKey)}
                  />
                }
                label={
                  <label className="cursor-pointer" htmlFor={controlId}>
                    {titleOf(measureKey)}
                  </label>
                }
              >
                {checked && (presentation.type === "line" || presentation.type === "bar") ? (
                  <span className="text-pa-faint text-xs">{onY2 ? "右轴" : "左轴"}</span>
                ) : null}
              </InspectorRow>

              {isOpen ? (
                <>
                  <InspectorRow indent label="系列颜色">
                    <span className="flex flex-wrap justify-end gap-1">
                      {SERIES_COLORS.map((option, colorIdx) => (
                        <ColorPill
                          aria-label={`${titleOf(measureKey)} 颜色 ${colorIdx + 1}`}
                          color={option}
                          key={option}
                          onClick={() => setSeriesPref(measureKey, { color: option })}
                          selected={option.toLowerCase() === color.toLowerCase()}
                        />
                      ))}
                    </span>
                  </InspectorRow>
                  <StyleSelectRow
                    items={SERIES_FORM_ITEMS}
                    label="系列形态"
                    onValueChange={(form) => setSeriesPref(measureKey, { form })}
                    value={
                      cartesian?.series.find(({ measure }) => measure.key === measureKey)?.mark ??
                      style.form ??
                      defaultSeriesMark(
                        presentation.type === "line" ? "line" : "bar",
                        onY2 ? 1 : 0,
                        dual,
                      )
                    }
                  />
                </>
              ) : null}
            </div>
          );
        })}
        {activeGroupBy ? (
          <Hint className="px-4 py-1.5">使用拆分系列时，颜色由各分类值自动分配。</Hint>
        ) : null}
      </InspectorSection>

      {(presentation.type === "bar" || presentation.type === "line" || summarySwitch !== null) && (
        <InspectorSection
          collapsible
          contentClassName={ROWS_CONTENT_CLASS}
          defaultExpanded
          icon={<EyeIcon />}
          title="显示"
        >
          {canStack ? (
            <SwitchField
              checked={presentation.stack === true}
              indent
              label="堆叠显示"
              onCheckedChange={(checked) =>
                onUpdatePresentation({ ...presentation, stack: checked || undefined })
              }
            />
          ) : presentation.type === "bar" && presentation.stack ? (
            <InspectorRow indent label={cartesian?.stackUnavailableReason ?? "当前系列无法堆叠"}>
              <Button
                onClick={() => onUpdatePresentation({ ...presentation, stack: undefined })}
                size="compact"
                variant="subtle"
              >
                关闭堆叠
              </Button>
            </InspectorRow>
          ) : null}

          {presentation.type === "bar" || presentation.type === "line" ? (
            <StyleSelectRow
              disabledKeys={activeGroupBy ? new Set(["main"] as const) : undefined}
              items={{
                none: "不显示",
                main: activeGroupBy ? "仅主系列（拆分时不可用）" : "仅主系列",
                all: "全部显示",
              }}
              label="数值标签"
              onValueChange={(next) =>
                onUpdatePrefs({
                  value_labels: next === "main" || next === "all" ? next : undefined,
                })
              }
              value={prefs.value_labels ?? "none"}
            />
          ) : null}

          {summarySwitch}
        </InspectorSection>
      )}
    </>
  );
}
