import {
  type CrystalBoxPayload,
  agentHandoff,
  observationExclusions,
  periodText,
  TRUST_BADGE_LABEL,
  type TrustBadge,
} from "@pa/kernel/protocol";
import {
  BookmarkPlus,
  ChevronDown,
  Copy,
  Download,
  Ellipsis,
  Info,
  LayoutDashboard,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Save,
  ShieldCheck,
  Split,
  Sparkles,
  X,
} from "lucide-react";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardHost, SaveSource } from "../card_host.ts";
import { createPortal } from "react-dom";
import { CardToolbarKit, CardToolbar, CardTrigger } from "./CardToolbar.tsx";
import type { Disclosure } from "./ActionButton.tsx";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { ProgressNote } from "./LoadingMark.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { iconTrigger } from "./control_kit.tsx";
import { observeElementSize } from "../theme/element_size.ts";
import {
  DefinitionHost,
  MeasureDefinition,
  MeasureInfo,
  measureLabel,
  titledMeasure,
} from "./MeasureDefinition.tsx";
import { gateText, RunBasis } from "./RunBasis.tsx";
import { TRUST } from "./trust.ts";
import type { ResultActions } from "./StageControls.tsx";

/** A title, marked only where the result is not of the official caliber. */
export function CardTitle({
  title,
  badge,
  children,
}: {
  title: string;
  badge: TrustBadge;
  /** What the title itself leads to. */
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <h2
        className="line-clamp-4 min-w-0 break-words text-balance font-medium text-lg text-primary leading-7 @max-sm:text-base @max-sm:leading-6"
        title={title}
      >
        {title}
      </h2>
      {children && <span className="-ml-1 shrink-0">{children}</span>}
      {badge !== "certified" && (
        <span
          data-trust-mark={badge}
          className={`mt-[5px] shrink-0 rounded-sm px-1.5 text-2xs leading-[18px] ${TRUST[badge].tone} ${badge === "draft" ? "bg-yellow-base/12" : "bg-blue-weaker"}`}
        >
          {TRUST_BADGE_LABEL[badge]}
        </span>
      )}
    </div>
  );
}

/** Keep long lists of active query conditions readable without pushing the result down. */
export function ConditionSummary({ children }: { children: string }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const el = text.current;
    if (!el || open) return;
    return observeElementSize(el, () => setCut(el.scrollHeight > el.clientHeight + 1));
  }, [open]);
  return (
    <div className="relative max-w-[88ch] shrink-0 text-secondary text-xs leading-5">
      <p ref={text} className={open ? "inline" : "line-clamp-2 text-balance"}>
        {children}
      </p>
      {cut && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`cursor-pointer rounded-xs text-primary hover:text-interactive-strong pa-focus ${open ? "ml-1" : "absolute right-0 bottom-0 bg-surface-primary pl-1 before:absolute before:inset-y-0 before:right-full before:w-8 before:bg-linear-to-l before:from-surface-primary"}`}
        >
          {open ? "收起" : "全文"}
        </button>
      )}
    </div>
  );
}

export function CardHeader({
  payload,
  host,
  fullscreen,
  onToggleFullscreen,
  actions,
  display,
  compactWorkspace,
  queryTrigger,
  settings,
  overflow,
  saveSource,
  hasRecords,
  attribution,
  children,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  actions: Pick<ResultActions, "copyTable" | "exportCsv">;
  display: ReactNode;
  compactWorkspace: boolean;
  queryTrigger: React.Ref<HTMLButtonElement>;
  settings: ReactNode;
  overflow: MenuEntry[];
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource: SaveSource;
  hasRecords?: boolean;
  /** The attribution panel of a card that can be explained. */
  attribution?: Disclosure & { toggle: () => void; trigger: React.Ref<HTMLButtonElement> };
  /** Provenance of derived measures. */
  children?: ReactNode;
}) {
  const kit = useContext(CardToolbarKit);
  const wasFullscreen = useRef(fullscreen);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (wasFullscreen.current && !fullscreen) zoomTrigger.current?.focus({ preventScroll: true });
    wasFullscreen.current = fullscreen;
  }, [fullscreen]);
  const header = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<"full" | "compact" | "minimal">("full");
  useLayoutEffect(() => {
    if (!kit && header.current)
      return observeElementSize(header.current, ({ width }) => {
        if (width) setLayout(width < 300 ? "minimal" : width < 560 ? "compact" : "full");
      });
  }, [kit]);
  const narrow = kit ? compactWorkspace : layout !== "full";
  const foldFullscreen = !kit && layout === "minimal" && !fullscreen;
  const original = !kit && attribution?.open;
  const explainLabel = attribution?.open ? "收起归因" : "归因拆解";
  const handoff = host.handoff && (() => host.handoff?.(agentHandoff(payload)));
  const action = (key: string, label: string, icon: ReactNode, onSelect?: () => void) =>
    onSelect
      ? [
          {
            key,
            label: original && key !== "explain" ? `${label}（原卡）` : label,
            icon,
            onSelect,
            disabled: host.busy,
          },
        ]
      : [];
  const saving = (save: CardHost["saveView"]) => save && (() => save(saveSource));
  const saves = [
    ...action(
      "save",
      hasRecords ? "将汇总存为视图" : "存为视图",
      <BookmarkPlus />,
      saving(host.saveView),
    ),
    ...action(
      "pin",
      hasRecords ? "将汇总添加到看板" : "添加到看板",
      <LayoutDashboard />,
      saving(host.pinToBoard),
    ),
  ];
  const others: MenuEntry[] = [
    ...overflow,
    ...(foldFullscreen && onToggleFullscreen
      ? [{ key: "fullscreen", label: "全屏", icon: <Maximize2 />, onSelect: onToggleFullscreen }]
      : []),
    ...action("explain", explainLabel, <Split />, narrow ? attribution?.toggle : undefined),
    ...action("handoff", "让 AI 调整", <Sparkles />, kit || narrow ? handoff : undefined),
    ...(!kit ? saves : []),
    ...action("saveMetric", "存为个人指标", <Save />, host.saveMetric),
    ...action("certify", "发布为官方指标", <ShieldCheck />, host.certify),
    ...action("copy", hasRecords ? "复制汇总表" : "复制表格", <Copy />, actions.copyTable),
    ...action("export", hasRecords ? "导出汇总 CSV" : "导出 CSV", <Download />, actions.exportCsv),
  ];
  if (kit) {
    const group = (key: string) =>
      ["copy", "export"].includes(key)
        ? "export"
        : ["saveMetric", "certify"].includes(key)
          ? "publish"
          : ["explain", "handoff"].includes(key)
            ? "analysis"
            : "query";
    for (const [i, entry] of others.entries()) {
      if (i && group(others[i - 1]!.key) !== group(entry.key)) entry.divider = true;
    }
  }
  const modes = (
    <>
      {display}
      {kit && compactWorkspace && others.length > 0 && (
        <kit.QueryDrawer disabled={host.busy} entries={others} triggerRef={queryTrigger} />
      )}
    </>
  );
  const zoom = !foldFullscreen && onToggleFullscreen && (
    <CardTrigger
      ref={zoomTrigger}
      type="button"
      className={iconTrigger}
      title={fullscreen ? "退出全屏" : "全屏"}
      aria-label={fullscreen ? "退出全屏" : "全屏"}
      onClick={onToggleFullscreen}
    >
      {fullscreen ? <Minimize2 /> : <Maximize2 />}
    </CardTrigger>
  );
  const tools = (
    <>
      {zoom}
      {kit && saves.length > 0 && (
        <CardMenu
          label="保存"
          title="保存"
          disabled={host.busy}
          entries={saves}
          className="pa-workspace-action pa-save-result pa-focus"
          align="end"
          trigger={
            <>
              <BookmarkPlus />
              <span>保存</span>
              <ChevronDown />
            </>
          }
        />
      )}
    </>
  );
  const measure = titledMeasure(payload);
  return (
    <header ref={header} className="@container relative">
      {kit && (
        <div className="pa-zoom-bar">
          {!fullscreen && kit.displaySlot ? createPortal(modes, kit.displaySlot) : modes}
          {!fullscreen && kit.zoomSlot ? createPortal(tools, kit.zoomSlot) : tools}
        </div>
      )}
      {host.busy && (
        <div className="pointer-events-none absolute -top-4 left-0 flex h-4 max-w-full items-center text-2xs">
          <ProgressNote decorative>
            {host.opening ? "正在打开新卡片…" : (host.busyLabel ?? "正在重算，仍显示上次结果")}
          </ProgressNote>
        </div>
      )}
      <div className="pa-title-block flex flex-wrap items-start gap-x-2 gap-y-1">
        <div className="min-w-[min(5rem,100%)] flex-1 pt-1">
          <CardTitle title={payload.title} badge={payload.trust_badge}>
            {measure && <MeasureInfo payload={payload} column={measure} />}
          </CardTitle>
        </div>
        {!compactWorkspace && (
          <CardToolbar>
            {!kit && display}
            {settings}
            {!narrow && attribution && (
              <CardTrigger
                type="button"
                className={iconTrigger}
                ref={attribution.trigger}
                toolbar="归因"
                aria-label={explainLabel}
                title={explainLabel}
                aria-expanded={attribution.open}
                aria-controls={attribution.panelId}
                onClick={attribution.toggle}
                disabled={host.busy}
              >
                <Split />
                {!kit && <span className="sr-only">{explainLabel}</span>}
              </CardTrigger>
            )}
            {!kit && !narrow && handoff && (
              <CardTrigger
                type="button"
                className={iconTrigger}
                title={original ? "让 AI 调整原卡" : "让 AI 调整"}
                aria-label={original ? "让 AI 调整原卡" : "让 AI 调整"}
                disabled={host.busy}
                onClick={handoff}
              >
                <Sparkles />
              </CardTrigger>
            )}
            {others.length > 0 && (
              <CardMenu
                triggerRef={narrow ? attribution?.trigger : undefined}
                toolbar="更多"
                label="更多操作"
                title="更多操作"
                align="end"
                className={iconTrigger}
                trigger={<Ellipsis />}
                entries={others}
              />
            )}
            {!kit && zoom}
          </CardToolbar>
        )}
        {children && <div className="order-1 w-full space-y-1">{children}</div>}
      </div>
    </header>
  );
}

export function ResultNotes({
  payload,
  measure,
  starred = [],
}: {
  measure?: string;
  payload: CrystalBoxPayload;
  /** The clocks the chart on stage marks with a star. */
  starred?: readonly string[];
}) {
  const suppressed =
    measure && payload.meta.suppressed_cell_count
      ? payload.rows.filter((row) => row[measure]?.suppressed).length
      : payload.meta.suppressed_cell_count;
  const exclusions = observationExclusions(payload, measure, "current", "result");
  const reference = observationExclusions(payload, measure, "reference", "result");
  if (!suppressed && !exclusions.length && !reference.length && !starred.length) return null;
  const note = "inline-flex items-center gap-1";
  return (
    <p className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-secondary">
      {suppressed > 0 && (
        <span className={note} data-governance="suppressed">
          <LockKeyhole className="size-3 shrink-0" />
          人数不足已隐藏 {suppressed} 个单元格
        </span>
      )}
      {starred.length > 0 && (
        <span data-governance="starred">
          * {starred.map(periodText).join("、")} 观察期未满，数值仍会变化
        </span>
      )}
      {exclusions.map((gate) => (
        <span key={JSON.stringify(gate)} className={note} data-governance="censored">
          {payload.comparison && "当前 · "}
          {gateText(payload, gate, { compact: true })}
        </span>
      ))}
      {reference.map((gate) => (
        <span key={JSON.stringify(gate)} className={note} data-governance="reference-censored">
          对照 · {gateText(payload, gate, { compact: true, reference: payload.comparison })}
        </span>
      ))}
    </p>
  );
}

export function ActionFeedback({ feedback }: { feedback: CardHost["feedback"] }) {
  if (feedback?.error)
    return (
      <div
        role="alert"
        className="flex shrink-0 items-start justify-between gap-2 rounded-lg bg-negative-surface px-3 py-2 text-negative text-xs"
      >
        <p className="min-w-0">{feedback.error}</p>
        {feedback.dismiss && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={feedback.dismiss}
            className="shrink-0 cursor-pointer rounded-xs pa-focus [&_svg]:size-3.5"
          >
            <X />
          </button>
        )}
      </div>
    );
  if (feedback?.notice)
    return (
      <p role="status" className="shrink-0 text-secondary text-xs">
        {feedback.notice}
      </p>
    );
  return null;
}

/** A tile and its compact menu share the same definition and run basis. */
export function tileCaliberEntry(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "copyText" | "metricRecipe"> = {},
) {
  const measure = titledMeasure(payload);
  const label = measure ? measureLabel(measure) : "运行依据";
  const panel = (
    <>
      {measure ? (
        <>
          <DefinitionHost value={host}>
            <MeasureDefinition payload={payload} column={measure} />
          </DefinitionHost>
          <hr className="mx-1.5 my-1.5 border-trans-10" />
        </>
      ) : (
        <h3 className="px-1.5 pt-1.5 font-medium text-primary text-sm">{label}</h3>
      )}
      <div className="p-1.5">
        <RunBasis payload={payload} copyText={host.copyText} />
      </div>
    </>
  );
  return { key: "caliber", label, icon: <Info />, panel, wide: true };
}

export function TileCaliber({
  payload,
  host,
}: {
  payload: CrystalBoxPayload;
  host?: Pick<CardHost, "copyText" | "metricRecipe">;
}) {
  const { label, icon, panel } = tileCaliberEntry(payload, host);
  return (
    <CardPopup
      key={payload.run_id}
      title={label}
      className={iconTrigger}
      label={label}
      wide
      trigger={icon}
    >
      {panel}
    </CardPopup>
  );
}
