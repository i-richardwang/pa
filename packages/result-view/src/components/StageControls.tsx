import {
  type ChartForm,
  DEFAULT_TREND_SERIES,
  MAX_TREND_SERIES,
  type PresentationMode,
} from "@pa/kernel/protocol";
import { Copy, Diff, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import type {
  ReadingSession,
  StageAction,
  StagePresentation,
} from "../compiler/stage_presentation.ts";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { CheckRow, chipButton, field, ListNote, quietButton, SearchField } from "./control_kit.tsx";
import { IconButton } from "./IconButton.tsx";
import { CHART_FORM_ICON, CHART_FORM_LABEL, ChartFormSwitch } from "./PlotEditor.tsx";
import { viewOption, ViewSwitch, type ViewVisual } from "./ViewSwitch.tsx";

export interface Stage {
  presentation: StagePresentation;
  state: ReadingSession;
  /** True when the chart stage exposes the multi-measure `PlotEditor`. */
  canMultiMeasure: boolean;
  dispatch: (action: StageAction) => void;
  switchMode: (mode: PresentationMode) => void;
}

export function viewVisual(presentation: StagePresentation): ViewVisual {
  const form = presentation.activeForm ?? presentation.previewForm;
  if (form) return { form };
  return presentation.capabilities.kinds.includes("matrix") ? { form: "matrix" } : {};
}

function formMenuEntries(
  forms: readonly ChartForm[],
  activeForm: ChartForm | undefined,
  dispatch: (action: StageAction) => void,
): MenuEntry[] {
  return forms.map((form) => {
    const Icon = CHART_FORM_ICON[form];
    return {
      key: `form:${form}`,
      label: CHART_FORM_LABEL[form],
      icon: <Icon />,
      checked: activeForm === form,
      onSelect: () => dispatch({ type: "set_form", form }),
    };
  });
}

function modeEntry(
  option: PresentationMode,
  mode: PresentationMode,
  visual: ViewVisual,
  switchMode: (mode: PresentationMode) => void,
): MenuEntry {
  const { label, icon: Icon } = viewOption(option, visual);
  return {
    key: `mode:${option}`,
    label,
    icon: <Icon />,
    checked: option === mode,
    onSelect: () => switchMode(option),
  };
}

export function SeriesPicker({
  allSeries,
  selectedSeries,
  onChange,
}: {
  allSeries: readonly { key: string; label: string }[];
  selectedSeries: readonly string[];
  onChange: (next: string[] | undefined) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const needle = keyword.trim().toLowerCase();
  const visible = needle
    ? allSeries.filter((item) => item.label.toLowerCase().includes(needle))
    : allSeries;
  return (
    <CardPopup
      className={`${chipButton} -mx-1.5 -my-1`}
      label="选择趋势对比项"
      trigger={
        <>
          <SlidersHorizontal />
          对比项 {selectedSeries.length}/{allSeries.length}
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-book text-2xs text-primary">最多同时对比 {MAX_TREND_SERIES} 项</span>
        <button type="button" onClick={() => onChange(undefined)} className={quietButton}>
          重置前 {DEFAULT_TREND_SERIES} 项
        </button>
      </div>
      <SearchField
        label="搜索对比项"
        placeholder="搜索名称…"
        value={keyword}
        onChange={setKeyword}
        className={`${field} mb-2`}
      />
      <div className="pa-fade-y max-h-56 space-y-0.5 overflow-y-auto">
        {visible.map((item) => {
          const checked = selectedSeries.includes(item.key);
          return (
            <CheckRow
              key={item.key}
              checked={checked}
              disabled={
                checked ? selectedSeries.length <= 1 : selectedSeries.length >= MAX_TREND_SERIES
              }
              onToggle={() =>
                onChange(
                  checked
                    ? selectedSeries.filter((s) => s !== item.key)
                    : [...selectedSeries, item.key],
                )
              }
            >
              {item.label}
            </CheckRow>
          );
        })}
        {visible.length === 0 && <ListNote>没有匹配项</ListNote>}
      </div>
    </CardPopup>
  );
}

/** The switches that change only how the rows on screen are read. */
export function StageSwitches({
  stage: { presentation, dispatch, switchMode },
  compact = false,
}: {
  stage: Stage;
  compact?: boolean;
}) {
  const { modes, mode, activeForm, availableForms, deltaToggle } = presentation;
  const showFormSwitch = mode === "chart" && activeForm !== undefined && availableForms.length > 1;
  const ActiveFormIcon = activeForm ? CHART_FORM_ICON[activeForm] : CHART_FORM_ICON.bar;
  return (
    <>
      {showFormSwitch && activeForm && !compact && (
        <ChartFormSwitch
          forms={availableForms}
          value={activeForm}
          onChange={(form) => dispatch({ type: "set_form", form })}
        />
      )}
      {showFormSwitch && activeForm && compact && (
        <CardMenu
          label="图型"
          title="切换图型"
          align="end"
          className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
          trigger={<ActiveFormIcon />}
          entries={formMenuEntries(availableForms, activeForm, dispatch)}
        />
      )}
      {deltaToggle && (
        <button
          type="button"
          onClick={() => dispatch({ type: "toggle_delta" })}
          className={chipButton}
        >
          {deltaToggle.label}
        </button>
      )}
      <ViewSwitch
        modes={modes}
        mode={mode}
        visual={viewVisual(presentation)}
        onChange={switchMode}
      />
    </>
  );
}

/**
 * What a tile lends its frame: the switches side by side, or behind one button where a finger
 * keeps them on screen for good and they would stand in the way of the title.
 * On coarse pointers, the display targets form a single mutually-exclusive radio group so exactly
 * one display mode/form is checked at any time.
 */
export function TileSwitches({ stage, onCopy }: { stage: Stage; onCopy?: () => void }) {
  const { presentation, dispatch, switchMode } = stage;
  const { modes, mode, activeForm, availableForms, deltaToggle } = presentation;
  const visual = viewVisual(presentation);
  const expandForms = modes.includes("chart") && availableForms.length > 1;
  const displayEntries: MenuEntry[] = expandForms
    ? [
        ...(modes.includes("kpi") ? [modeEntry("kpi", mode, visual, switchMode)] : []),
        ...formMenuEntries(availableForms, mode === "chart" ? activeForm : undefined, dispatch),
        ...(modes.includes("table") ? [modeEntry("table", mode, visual, switchMode)] : []),
      ]
    : (modes.length > 1 ? modes : []).map((option) => modeEntry(option, mode, visual, switchMode));
  const entries: MenuEntry[] = [
    ...displayEntries,
    ...(deltaToggle
      ? [
          {
            key: "delta",
            label: deltaToggle.label,
            icon: <Diff />,
            onSelect: () => dispatch({ type: "toggle_delta" }),
          },
        ]
      : []),
    ...(onCopy ? [{ key: "copy", label: "复制表格", icon: <Copy />, onSelect: onCopy }] : []),
  ];
  const { icon: Current } = viewOption(mode, visual);
  const folds = entries.length > 1;
  return (
    <>
      <div className={`flex items-center ${folds ? "pointer-coarse:hidden" : ""}`}>
        <StageSwitches stage={stage} compact />
        {onCopy && (
          <IconButton label="复制表格" onClick={onCopy}>
            <Copy />
          </IconButton>
        )}
      </div>
      {folds && (
        <div className="hidden pointer-coarse:block">
          <CardMenu
            label="显示方式"
            title="显示方式"
            align="end"
            className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
            trigger={<Current />}
            entries={entries}
          />
        </div>
      )}
    </>
  );
}
