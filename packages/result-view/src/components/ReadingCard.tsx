import {
  columnDefinition,
  columnDrilldown,
  comparisonGaps,
  resolveLeafLabels,
  termText,
  type CrystalBoxPayload,
  dotted,
  resultContext,
} from "@pa/kernel/protocol";
import { BookmarkPlus, Copy, Download, Ellipsis, ExternalLink, Minimize2 } from "lucide-react";
import { createPortal } from "react-dom";
import type { ReadingCardHost, SaveSource } from "../card_host.ts";
import { IconButton } from "./IconButton.tsx";
import { ActionButton } from "./ActionButton.tsx";
import { CardTitle, ConditionSummary, tileCaliberEntry } from "./CardHeader.tsx";
import {
  MeasureWarnings,
  StageNotes,
  useCardLayout,
  useCardStage,
  useCurrentPayload,
} from "./CardSurface.tsx";
import { ChartStage, stagePicker, StageSwitches } from "./ChartStage.tsx";
import { compareSummary, ComparisonNotice, DiffBanner } from "./ComparisonView.tsx";
import { DefinitionHost, MeasureInfo, titledMeasure } from "./MeasureDefinition.tsx";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { iconTrigger } from "./control_kit.tsx";
import { presentationEntries } from "./StageControls.tsx";
import { CardFooter } from "./RunBasis.tsx";

export interface ReadingCardProps<H extends ReadingCardHost = ReadingCardHost> {
  payload: CrystalBoxPayload;
  host?: H & Record<Exclude<keyof H, keyof ReadingCardHost>, never>;
  frame: "compact" | "standard";
  supplement?: React.ReactNode;
  /** Undefined leaves the switches on the stage, null hides them. */
  tools?: HTMLElement | null;
  /** Undefined keeps the measure on the stage, null hides it. */
  pickerSlot?: HTMLElement | null;
  saveEntries?: (source: SaveSource) => MenuEntry[];
  /** Group presentation, provenance and host actions in one menu beside the title. */
  condensedTools?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

/** A ratio opens its denominator. Leave more complex expressions to the full definition. */
function recordFilters(payload: CrystalBoxPayload, key: string): string[] {
  const use = columnDefinition(payload, key);
  if (!use) return [];
  const { reading, bound_args } = use;
  const [measure] = reading.measures;
  const formula = measure?.formula;
  const term =
    columnDrilldown(payload, key)?.kind === "denominator"
      ? formula?.t === "op" && formula.op === "/"
        ? formula.args[1]
        : undefined
      : formula;
  const figure = term?.t === "figure" && reading.figures[term.key];
  if (!figure) return [];
  const steps = reading.rows[figure.rows]?.steps ?? [];
  const conditions = steps.flatMap((step) => (step.r === "filter" ? [step.where] : []));
  if (figure.where) conditions.push(figure.where);
  if (!conditions.length) return [];
  const ctx = {
    labels: resolveLeafLabels(measure, reading),
    params: Object.fromEntries(Object.entries(bound_args).map(([name, arg]) => [name, arg.value])),
  };
  return conditions.map((condition) => termText(condition, ctx));
}

export function RecordConditions({
  payload,
  measure,
  inline = false,
}: {
  payload: CrystalBoxPayload;
  measure: string;
  inline?: boolean;
}) {
  const scope = inline ? [] : resultContext(payload, { measure }).scope;
  const text = dotted([...new Set([...scope, ...recordFilters(payload, measure)])]);
  return text ? <ConditionSummary key={text}>{text}</ConditionSummary> : null;
}

/** A tile's frame already names the clock. A full-screen result has to stand on its own. */
function ActiveConditions({ payload, tile }: { payload: CrystalBoxPayload; tile: boolean }) {
  const { clock, scope, order } = resultContext(payload);
  const text = dotted(
    [...scope, order, !tile && compareSummary(payload), !tile && clock].filter(Boolean),
  );
  if (!text) return null;
  return (
    <section aria-label="生效条件" className="wrap-anywhere shrink-0 tabular-nums">
      <ConditionSummary key={text}>{text}</ConditionSummary>
    </section>
  );
}

export function ReadingCard<H extends ReadingCardHost>({
  payload: source,
  supplement,
  host: provided,
  frame,
  tools,
  pickerSlot,
  expanded,
  onExpandedChange,
  saveEntries,
  condensedTools,
}: ReadingCardProps<H>) {
  const { copyText, metricRecipe, drilldown, exportCsv, onExplore }: ReadingCardHost =
    provided ?? {};
  const payload = useCurrentPayload(source);
  const { fullscreen, toggleFullscreen, article } = useCardLayout(
    payload.title,
    provided,
    true,
    expanded,
    onExpandedChange,
  );
  // Forward only reading capabilities, even when the caller supplies a structurally wider object.
  const host = { copyText, drilldown, exportCsv };
  const { stage, table, actions } = useCardStage(payload, host, fullscreen);
  const { shown, stageKind } = stage.presentation;
  const saves = saveEntries?.(stage.presentation.saveSource) ?? [];
  const folded = condensedTools && !fullscreen && tools !== undefined;
  const menuLabel = folded ? "卡片操作" : "保存这张卡片";
  let entries = saves;
  if (folded) {
    entries = [tileCaliberEntry(payload, { copyText, metricRecipe })];
    if (onExplore)
      entries.push({
        key: "explore",
        label: "在探索中打开",
        icon: <ExternalLink />,
        onSelect: onExplore,
      });
    if (actions.copyTable)
      entries.push({
        key: "copy",
        label: supplement ? "复制汇总表" : "复制表格",
        icon: <Copy />,
        onSelect: actions.copyTable,
      });
    const modes = actions.display ? presentationEntries(actions.display) : [];
    for (const group of [saves, modes]) {
      const [first, ...rest] = group;
      if (first) entries.push({ ...first, divider: true }, ...rest);
    }
  }
  const menu = entries.length > 0 && (
    <CardMenu
      label={menuLabel}
      title={menuLabel}
      className={iconTrigger}
      align="end"
      trigger={folded ? <Ellipsis /> : <BookmarkPlus />}
      entries={entries}
    />
  );
  const summary =
    !supplement &&
    !fullscreen &&
    shown === "kpi" &&
    payload.rows.length === 1 &&
    payload.columns.filter((column) => column.role === "measure").length === 1;
  const compared =
    !fullscreen &&
    shown === "kpi" &&
    payload.comparison?.comparable &&
    !payload.comparison.suppressed_delta_count &&
    !comparisonGaps(payload.comparison);
  const measure = titledMeasure(payload);
  const inCaption = !fullscreen && pickerSlot !== undefined;
  const picker = stagePicker(payload, false, stage, inCaption);
  return (
    <DefinitionHost value={{ copyText, metricRecipe }}>
      <article
        {...article}
        aria-busy={false}
        data-trust={payload.trust_badge}
        data-stage-kind={stageKind}
        data-surface={fullscreen ? "standard" : summary ? "summary" : frame}
      >
        {fullscreen && (
          <header className="@container flex flex-wrap items-start gap-2">
            <div className="min-w-[min(8rem,100%)] flex-1">
              <CardTitle title={payload.title} badge={payload.trust_badge}>
                {measure && <MeasureInfo payload={payload} column={measure} />}
              </CardTitle>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-1">
              <StageSwitches actions={actions} compact />
              {menu}
              {actions.exportCsv && (
                <IconButton
                  label={supplement ? "导出汇总 CSV" : "导出 CSV"}
                  onClick={actions.exportCsv}
                >
                  <Download />
                </IconButton>
              )}
              {onExplore && (
                <ActionButton label="在探索中打开" icon={<ExternalLink />} onClick={onExplore} />
              )}
              {toggleFullscreen && (
                <IconButton label="退出全屏" onClick={toggleFullscreen}>
                  <Minimize2 />
                </IconButton>
              )}
            </div>
          </header>
        )}
        <ActiveConditions payload={payload} tile={!fullscreen} />
        <MeasureWarnings payload={payload} />
        {inCaption && picker && pickerSlot && createPortal(picker, pickerSlot)}
        <ChartStage
          hasRecords={!!supplement}
          payload={payload}
          host={host}
          scene={{ kind: "reading", frame, fullscreen }}
          summary={summary}
          actions={actions}
          picker={!inCaption && picker}
          tools={folded ? null : tools}
          stage={stage}
          table={table}
        />
        <StageNotes payload={payload} stage={stage} />
        {payload.comparison && !compared && <ComparisonNotice comparison={payload.comparison} />}
        {!!payload.diffs?.length && (
          <DiffBanner
            key={payload.run_id}
            compact={!fullscreen}
            diffs={payload.diffs}
            reading={payload.reading}
          />
        )}
        {supplement}
        {!fullscreen && tools && menu && createPortal(menu, tools)}
        {fullscreen && (
          <CardFooter
            payload={payload}
            copyText={copyText}
            recordsElsewhere={false}
            receipt={table.notice}
          />
        )}
      </article>
    </DefinitionHost>
  );
}
