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
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CardHost, SaveSource } from "../card_host.ts";
import { ActionButton, type Disclosure } from "./ActionButton.tsx";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { iconTrigger } from "./control_kit.tsx";
import { IconButton } from "./IconButton.tsx";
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
  saveSource,
  attribution,
  display,
  children,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  actions: Pick<ResultActions, "copyTable" | "exportCsv">;
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource: SaveSource;
  /** The attribution panel of a card that can be explained. */
  attribution?: Disclosure & { toggle: () => void };
  display?: ReactNode;
  /** Provenance of derived measures. */
  children?: ReactNode;
}) {
  const action = (key: string, label: string, icon: ReactNode, onSelect?: () => void) =>
    onSelect
      ? [
          {
            key,
            label: attribution?.open ? `${label}（原卡）` : label,
            icon,
            onSelect,
            disabled: host.busy,
          },
        ]
      : [];
  const saving = (save: CardHost["saveView"]) => save && (() => save(saveSource));
  const others: MenuEntry[] = [
    ...action("pin", "添加到看板", <LayoutDashboard />, saving(host.pinToBoard)),
    ...action("save", "存为视图", <BookmarkPlus />, saving(host.saveView)),
    ...action("saveMetric", "存为个人指标", <Save />, host.saveMetric),
    ...action("certify", "发布为官方指标", <ShieldCheck />, host.certify),
    ...action("copy", "复制表格", <Copy />, actions.copyTable),
    ...action("export", "导出 CSV", <Download />, actions.exportCsv),
  ];
  const measure = titledMeasure(payload);
  return (
    <header className="@container relative">
      {host.busy && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-4 flex h-4 items-center justify-center gap-2 text-2xs text-secondary"
        >
          <span className="pa-calculating" />
          {host.opening ? "正在打开新卡片…" : "正在重算…"}
          <span className="pa-calculating" />
        </div>
      )}
      <div className="flex flex-wrap items-start gap-x-1.5">
        <div className="min-w-[min(8rem,100%)] flex-1">
          <CardTitle title={payload.title} badge={payload.trust_badge}>
            {measure && <MeasureInfo payload={payload} column={measure} />}
          </CardTitle>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-0.5">
          {display}
          {attribution && (
            <ActionButton
              label={attribution.open ? "收起归因" : "归因拆解"}
              icon={<Split />}
              onClick={attribution.toggle}
              disabled={host.busy}
              disclosure={attribution}
              iconOnly
            />
          )}
          {host.handoff && (
            <IconButton
              label={attribution?.open ? "让 AI 调整原卡" : "让 AI 调整"}
              disabled={host.busy}
              onClick={() => host.handoff?.(agentHandoff(payload))}
            >
              <Sparkles />
            </IconButton>
          )}
          {others.length > 0 && (
            <CardMenu
              label="更多操作"
              title="更多操作"
              align="end"
              className={iconTrigger}
              trigger={<Ellipsis />}
              entries={others}
            />
          )}
          {onToggleFullscreen && (
            <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
              {fullscreen ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>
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

/** What a tile's frame offers to read about it: the measure its title names, and what its run met. */
export function TileCaliber({
  payload,
  host = {},
}: {
  payload: CrystalBoxPayload;
  host?: Pick<CardHost, "copyText" | "metricRecipe">;
}) {
  const measure = titledMeasure(payload);
  const label = measure ? measureLabel(measure) : "运行依据";
  return (
    <CardPopup
      key={payload.run_id}
      title={label}
      className={iconTrigger}
      label={label}
      wide
      trigger={<Info />}
    >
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
    </CardPopup>
  );
}
