import { SERIES_COLORS, type TableShadingDefaults, tableShadingDefaults } from "@pa/result-view";
import {
  type CatalogDto,
  inspectChartForm,
  type Presentation,
  type QueryResult,
  type TableShadingPreferences,
} from "@pa/semantic";
import { Settings2Icon } from "lucide-react";
import type * as React from "react";
import { useMemo } from "react";
import {
  CheckboxField,
  Hint,
  InspectorChoices,
  InspectorField,
  InspectorOptions,
  InspectorSection,
  RadioField,
  RadioGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import type { ChartSeriesModel } from "./chart_series";
import { setIncludeTotals, type WorkbenchDraft } from "./draft";
import { TableShadingSettings } from "./TableShadingSettings";
import type { PresentationModel } from "./use_presentation_model";

const VALUE_LABEL_ITEMS: Record<"none" | "main" | "all", string> = {
  none: "不显示",
  main: "仅主系列",
  all: "全部显示",
};

const SPLIT_VALUE_LABEL_ITEMS: Record<"none" | "all", string> = {
  none: "不显示",
  all: "全部显示",
};

const SHADING_STYLE_ITEMS: Record<"none" | "values" | "colors", string> = {
  none: "不着色",
  values: "数值与颜色",
  colors: "仅颜色",
};

function OptionSelect<K extends string>({
  label,
  items,
  value,
  onValueChange,
}: {
  label: string;
  items: Record<K, string>;
  value: K;
  onValueChange: (value: K) => void;
}): React.ReactElement {
  const keys = Object.keys(items) as K[];
  return (
    <Select
      onValueChange={(next) => {
        const key = keys.find((item) => item === next);
        if (key) onValueChange(key);
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} size="sm">
        <SelectValue>{items[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {keys.map((key) => (
          <SelectItem key={key} value={key}>
            {items[key]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function withReason(
  key: string,
  reason: string | undefined,
  node: React.ReactElement,
): React.ReactElement {
  if (!reason) return node;
  return (
    <Tooltip disableHoverablePopup key={key}>
      <TooltipTrigger render={<span className="inline-flex max-w-full" />}>{node}</TooltipTrigger>
      <TooltipPopup>{reason}</TooltipPopup>
    </Tooltip>
  );
}

function chartOptionFields({
  model,
  series,
  result,
  rankLayout,
}: {
  model: PresentationModel;
  series: ChartSeriesModel;
  result: QueryResult | null | undefined;
  rankLayout: boolean;
}): React.ReactElement[] {
  const { pool, titleOf, updatePresentation } = model;
  const { view, cartesian, channels } = series;
  const activeX = channels?.x;
  const activeGroupBy = channels?.groupBy;
  const fields: React.ReactElement[] = [];

  if (pool.measures.length > 1) {
    const choices = pool.measures.map((key) => {
      const state = series.measure(key);
      const title = titleOf(key);
      return withReason(
        key,
        state.disabledReason,
        series.singleMeasure ? (
          <RadioField disabled={!state.next} key={key} label={title} value={key} />
        ) : (
          <CheckboxField
            checked={state.checked}
            disabled={!state.next}
            key={key}
            label={title}
            onCheckedChange={() => series.selectChannels(state.next)}
          />
        ),
      );
    });
    fields.push(
      <InspectorField key="measures" label="显示指标" wide>
        {series.singleMeasure ? (
          <RadioGroup
            aria-label="选择显示指标"
            layout="wrap"
            onValueChange={(value) => {
              if (typeof value === "string") {
                series.selectChannels(series.measure(value).next);
              }
            }}
            value={series.currentY[0] ?? ""}
          >
            {choices}
          </RadioGroup>
        ) : (
          <InspectorChoices>{choices}</InspectorChoices>
        )}
      </InspectorField>,
    );
  }

  if (series.canSelectCategoryX && pool.dimensions.length > 1) {
    const selected = activeX ?? pool.dimensions[0];
    fields.push(
      <InspectorField key="x" label="分类轴">
        <OptionSelect
          items={Object.fromEntries(pool.dimensions.map((key) => [key, titleOf(key)]))}
          label="分类轴"
          onValueChange={(x) => {
            if (view.type === "pie") updatePresentation({ ...view, x });
            if (view.type === "bar")
              updatePresentation({
                ...view,
                x,
                groupBy: x === activeGroupBy ? activeX : activeGroupBy,
              });
          }}
          value={selected}
        />
      </InspectorField>,
    );
  }

  if (series.splitOptions.length > 1) {
    const selected = activeGroupBy ?? series.splitOptions[0];
    fields.push(
      <InspectorField key="split" label="拆分系列">
        <OptionSelect
          items={Object.fromEntries(series.splitOptions.map((key) => [key, titleOf(key)]))}
          label="拆分系列"
          onValueChange={(groupBy) => {
            if (view.type === "line") updatePresentation({ ...view, groupBy });
            if (view.type === "bar")
              updatePresentation({
                ...view,
                groupBy,
                x: groupBy === activeX ? activeGroupBy : activeX,
              });
          }}
          value={selected}
        />
      </InspectorField>,
    );
  }

  if (view.type === "bar") {
    const locked = series.orientationLockedReason;
    fields.push(
      <InspectorField blocked={locked} key="orientation" label="方向">
        <ToggleGroup
          aria-label="柱图方向"
          disabled={Boolean(locked)}
          grow
          onValueChange={(next) => {
            if ((next === "horizontal" || next === "vertical") && next !== series.direction) {
              updatePresentation({ ...view, orientation: next });
            }
          }}
          size="small"
          value={series.direction}
        >
          {(["horizontal", "vertical"] as const).map((orientation) => {
            const availability = result && inspectChartForm(result, { ...view, orientation });
            const reason =
              (orientation === "horizontal" && locked) ||
              (availability && !availability.enabled ? availability.reason : undefined);
            return (
              <Tooltip disabled={!reason} key={orientation}>
                <TooltipTrigger render={<span className="flex flex-1 basis-0" />}>
                  <ToggleGroupItem
                    aria-description={reason || undefined}
                    disabled={Boolean(reason)}
                    value={orientation}
                  >
                    {orientation === "horizontal" ? "横向" : "纵向"}
                  </ToggleGroupItem>
                </TooltipTrigger>
                <TooltipPopup>{reason}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </InspectorField>,
    );
  }

  if (series.cartesianType && !rankLayout) {
    fields.push(
      <InspectorField key="labels" label="数值标签">
        {activeGroupBy ? (
          <OptionSelect
            items={SPLIT_VALUE_LABEL_ITEMS}
            label="数值标签"
            onValueChange={(next) => series.setValueLabels(next === "none" ? undefined : next)}
            value={series.valueLabels ? "all" : "none"}
          />
        ) : (
          <OptionSelect
            items={VALUE_LABEL_ITEMS}
            label="数值标签"
            onValueChange={(next) => series.setValueLabels(next === "none" ? undefined : next)}
            value={series.valueLabels ?? "none"}
          />
        )}
      </InspectorField>,
    );
  }

  if (view.type === "bar" && !cartesian?.overlay && (cartesian || view.stack)) {
    const unavailable = cartesian?.stackUnavailableReason;
    fields.push(
      <InspectorField key="display" label="显示" wide>
        <InspectorChoices>
          {withReason(
            "stack",
            view.stack ? undefined : unavailable,
            <CheckboxField
              checked={view.stack === true}
              disabled={!view.stack && Boolean(unavailable)}
              label="堆叠显示"
              onCheckedChange={(checked) =>
                updatePresentation({ ...view, stack: checked || undefined })
              }
            />,
          )}
        </InspectorChoices>
        {view.stack && unavailable ? <Hint>{unavailable}</Hint> : null}
      </InspectorField>,
    );
  }

  return fields;
}

function tableOptionFields({
  catalog,
  draft,
  model,
  view,
  shadingDefaults,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  model: PresentationModel;
  view: Extract<Presentation, { type: "table" }>;
  shadingDefaults: TableShadingDefaults | null;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement[] {
  const { pool, includeTotals, updatePresentation } = model;
  const shading = view.preferences?.table_shading;
  const setShading = (table_shading: TableShadingPreferences | undefined) =>
    updatePresentation({ ...view, preferences: { ...view.preferences, table_shading } });
  const style: "none" | "values" | "colors" = !shading
    ? "none"
    : shading.values === false
      ? "colors"
      : "values";
  const patchShading = (patch: Partial<TableShadingPreferences>) =>
    setShading({ palette: SERIES_COLORS[0], ...shading, ...patch });

  const fields: React.ReactElement[] = [
    <InspectorField key="shading" label="热力着色">
      <OptionSelect
        items={SHADING_STYLE_ITEMS}
        label="热力着色"
        onValueChange={(next) => {
          if (next === "none") setShading(undefined);
          else patchShading({ values: next === "values" ? undefined : false });
        }}
        value={style}
      />
    </InspectorField>,
  ];
  if (shading) {
    fields.push(
      <InspectorField key="palette" label="配色与阈值">
        <TableShadingSettings
          defaults={shadingDefaults}
          onChange={patchShading}
          shading={shading}
        />
      </InspectorField>,
    );
  }
  if (pool.measures.length > 0 && draft.query.dimensions?.length) {
    fields.push(
      <InspectorField key="display" label="显示" wide>
        <InspectorChoices>
          <CheckboxField
            checked={includeTotals}
            label="显示总计"
            onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked, catalog))}
          />
        </InspectorChoices>
      </InspectorField>,
    );
  }
  return fields;
}

// 选项分区：按当前图型列出适用的显示设置，两列排布，默认收起。
export function OptionsSection({
  catalog,
  draft,
  model,
  series,
  result,
  rankLayout,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  model: PresentationModel;
  series: ChartSeriesModel | null;
  result: QueryResult | null | undefined;
  rankLayout: boolean;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement | null {
  const shadingDefaults = useMemo(() => (result ? tableShadingDefaults(result) : null), [result]);
  const fields =
    model.presentation.type === "table"
      ? tableOptionFields({
          catalog,
          draft,
          model,
          view: model.presentation,
          shadingDefaults,
          onChange,
        })
      : series
        ? chartOptionFields({ model, series, result, rankLayout })
        : [];
  if (fields.length === 0) return null;
  return (
    <InspectorSection collapsible defaultExpanded={false} icon={<Settings2Icon />} title="选项">
      <InspectorOptions>{fields}</InspectorOptions>
    </InspectorSection>
  );
}
