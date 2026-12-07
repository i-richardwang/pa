import { chartTitles, type CompiledView } from "@pa/result-view";
import type { CatalogDto, Diagnostic, PresentationType } from "@pa/semantic";
import { ChartColumnIcon, ChartLineIcon, ChartPieIcon, HashIcon, TableIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import {
  Button,
  Hint,
  InspectorBody,
  InspectorStrip,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { BreakdownSection } from "./BreakdownSection";
import { chartSeriesModel } from "./chart_series";
import { type ColumnDialogState, ColumnEditorDialog } from "./ColumnEditorDialog";
import { CompareSection } from "./CompareSection";
import { setDraftPresentationType, setDraftTime, type WorkbenchDraft } from "./draft";
import { FilterSection } from "./FilterSection";
import { MetricsSection } from "./MetricsSection";
import { OptionsSection } from "./OptionsSection";
import { type PresentationModel, usePresentationModel } from "./use_presentation_model";

const FORM_ICONS: Record<PresentationType, React.ReactNode> = {
  line: <ChartLineIcon />,
  bar: <ChartColumnIcon />,
  kpi: <HashIcon />,
  table: <TableIcon />,
  pie: <ChartPieIcon />,
};

function ChartTypeRow({
  draft,
  model,
  onChange,
}: {
  draft: WorkbenchDraft;
  model: PresentationModel;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const { presentation, formOptions, chartUnavailableReason, pool } = model;
  return (
    <>
      <InspectorStrip>
        <ToggleGroup
          aria-label="图表类型"
          grow
          onValueChange={([form]) => {
            const next = formOptions.find((option) => option.form === form)?.form;
            if (next && next !== presentation.type) {
              onChange(setDraftPresentationType(draft, next, pool));
            }
          }}
          value={[chartUnavailableReason ? "table" : presentation.type]}
        >
          {formOptions.map(({ form, reason }) => {
            const label = chartTitles[form];
            return (
              <Tooltip disableHoverablePopup key={form}>
                <TooltipTrigger render={<span className="flex flex-1 basis-0" />}>
                  <ToggleGroupItem aria-label={label} disabled={Boolean(reason)} value={form}>
                    {FORM_ICONS[form]}
                  </ToggleGroupItem>
                </TooltipTrigger>
                <TooltipPopup>{reason ?? label}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </InspectorStrip>
      {chartUnavailableReason ? (
        <InspectorStrip>
          <div className="flex flex-col gap-2 rounded-md border border-trans-10 bg-trans-2 p-3">
            <p className="font-book text-2xs text-primary">
              原设「{chartTitles[presentation.type]}」暂不适用于当前结果
            </p>
            <Hint>{chartUnavailableReason}</Hint>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <Button
                onClick={() => model.updatePresentation({ type: "table" })}
                size="xs"
                variant="secondary"
              >
                采用表格设置
              </Button>
            </div>
          </div>
        </InspectorStrip>
      ) : null}
    </>
  );
}

// 探索页签：图型条与分组、筛选、指标、对比、选项五个分区。
export function ExplorePanel({
  catalog,
  draft,
  compiled,
  diagnostics,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  compiled: CompiledView | null;
  diagnostics: readonly Diagnostic[];
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const [columnDialog, setColumnDialog] = useState<ColumnDialogState>(null);
  const result = compiled?.result;
  const model = usePresentationModel({ draft, catalog, result, onChange });
  // 图型本身画不出时舞台改为表格，图表设置一并隐藏，免得改动它们把看不见的图型固定下来。
  const series = model.chartFormBlocked ? null : chartSeriesModel(model);
  const rankLayout = compiled?.block.type === "bar" && compiled.block.chart.layout === "rank";

  return (
    <>
      <InspectorBody face="settings">
        <ChartTypeRow draft={draft} model={model} onChange={onChange} />
        <BreakdownSection
          catalog={catalog}
          diagnostics={diagnostics}
          draft={draft}
          model={model}
          onChange={onChange}
        />
        <FilterSection catalog={catalog} draft={draft} onChange={onChange} />
        <MetricsSection
          catalog={catalog}
          draft={draft}
          onChange={onChange}
          onOpenColumn={setColumnDialog}
          series={series}
        />
        <CompareSection
          catalog={catalog}
          onChangeTime={(time) => onChange(setDraftTime(draft, time))}
          query={draft.query}
        />
        <OptionsSection
          catalog={catalog}
          draft={draft}
          model={model}
          onChange={onChange}
          rankLayout={rankLayout}
          result={result}
          series={series}
        />
      </InspectorBody>
      <ColumnEditorDialog
        catalog={catalog}
        draft={draft}
        onChange={onChange}
        onClose={() => setColumnDialog(null)}
        state={columnDialog}
      />
    </>
  );
}
