import {
  type CrystalBoxPayload,
  emptyMeasureNotes,
  observationExclusions,
  periodText,
  TRUST_BADGE_LABEL,
  type TrustBadge,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import {
  BookmarkPlus,
  Copy,
  Download,
  Ellipsis,
  FileCode,
  Info,
  LayoutDashboard,
  LockKeyhole,
  Maximize2,
  Minimize2,
  ShieldCheck,
  Split,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { ActionButton, type Disclosure } from "./ActionButton.tsx";
import { CardMenu, type MenuAction, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { iconTrigger } from "./control_kit.tsx";
import { IconButton } from "./IconButton.tsx";
import { observeElementSize } from "../theme/element_size.ts";
import { LoadingMark } from "./LoadingMark.tsx";
import {
  MeasureDefinition,
  MeasureInfo,
  measureLabel,
  titledMeasure,
} from "./MeasureDefinition.tsx";
import { gateText, RunBasis } from "./RunBasis.tsx";
import { TRUST } from "./trust.ts";
import { YamlText } from "./YamlText.tsx";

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
        className="line-clamp-4 min-w-0 break-words font-medium text-lg text-primary leading-7"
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

/** Tiles share their height with the plot. A longer note expands in place. */
export function Description({
  children,
  compact = false,
}: {
  children: string;
  compact?: boolean;
}) {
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
      <p ref={text} className={open ? "inline" : compact ? "line-clamp-1" : "line-clamp-2"}>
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

/** Actions a header names in full; the others wait in its menu. */
const NAMED_ACTIONS = 2;

type Action = MenuAction & {
  icon: ReactNode;
  disclosure?: Disclosure;
  /** Comes and goes with what is on stage, so it never takes a place among the named ones. */
  passing?: boolean;
};

export function CardHeader({
  payload,
  host,
  fullscreen,
  onToggleFullscreen,
  onCopyTable,
  presentation,
  attribution,
  children,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  /** Present while the table is on stage and the host can write to the clipboard. */
  onCopyTable?: () => void;
  /** How the reader chose to see the result, which a view saved from here keeps. */
  presentation?: ViewPresentation;
  /** The attribution panel of a card that can be explained. */
  attribution?: Disclosure & { toggle: () => void };
  /** What else is said about the result, along with its description. */
  children?: ReactNode;
}) {
  const action = (key: string, label: string, icon: ReactNode, onSelect?: () => void) =>
    onSelect ? [{ key, label, icon, onSelect, disabled: host.busy }] : [];
  const saving = (save: CardHost["saveView"]) => save && (() => save(presentation));
  const actions: Action[] = [
    ...action(
      "explain",
      attribution?.open ? "收起归因" : "归因拆解",
      <Split />,
      attribution?.toggle,
    ).map((entry) => ({ ...entry, disclosure: attribution })),
    ...action("pin", "添加到看板", <LayoutDashboard />, saving(host.pinToBoard)),
    ...action("save", "存为视图", <BookmarkPlus />, saving(host.saveView)),
    ...action("certify", "发布为官方指标", <ShieldCheck />, host.certify),
    ...action("copy", "复制表格", <Copy />, onCopyTable).map((entry) => ({
      ...entry,
      passing: true,
    })),
    ...action("export", "导出 CSV", <Download />, host.exportCsv),
  ];
  const named = actions.filter(({ passing }) => !passing).slice(0, NAMED_ACTIONS);
  const others: MenuEntry[] = [
    ...actions.filter((entry) => !named.includes(entry)),
    {
      key: "view",
      label: "视图定义",
      icon: <FileCode />,
      panel: (
        <>
          <h3 className="mb-2.5 font-medium text-primary text-sm">视图定义</h3>
          <YamlText value={payload.view_spec} copyText={host.copyText} />
        </>
      ),
    },
  ];
  const measure = titledMeasure(payload);
  const running = host.busy && (
    <span
      role="status"
      className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap text-2xs text-secondary @lg:mr-1 @lg:ml-3"
    >
      <LoadingMark size="small" decorative className="w-auto" />
      正在重算…
    </span>
  );
  return (
    <header className="@container">
      <div className="flex flex-wrap items-start gap-x-3">
        <div className="min-w-0 flex-1">
          <CardTitle title={payload.title} badge={payload.trust_badge}>
            {measure && <MeasureInfo payload={payload} column={measure} host={host} />}
          </CardTitle>
        </div>
        {named.length > 0 && (
          <div className="-ml-1.5 order-2 mt-1 flex w-full items-center gap-0.5 @lg:order-none @lg:mt-0 @lg:ml-0 @lg:w-auto">
            {named.map(({ key, label, icon, onSelect, disabled, disclosure }) => (
              <ActionButton
                key={key}
                label={label}
                icon={icon}
                onClick={onSelect}
                disabled={disabled}
                disclosure={disclosure}
              />
            ))}
            {running}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-0.5 @lg:-ml-2.5">
          {named.length === 0 && running}
          <CardMenu
            label="更多操作"
            title="更多操作"
            align="end"
            className={iconTrigger}
            trigger={<Ellipsis />}
            entries={others}
          />
          {onToggleFullscreen && (
            <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
              {fullscreen ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>
        {(payload.description || children) && (
          <div className="order-1 w-full space-y-1">
            {payload.description && (
              <Description key={payload.description}>{payload.description}</Description>
            )}
            {children}
          </div>
        )}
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
  const empty = emptyMeasureNotes(payload);
  if (!suppressed && !exclusions.length && !reference.length && !starred.length && !empty.length)
    return null;
  const note = "inline-flex items-center gap-1";
  return (
    <p className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-secondary">
      {empty.map((text) => (
        <span key={text}>{text}</span>
      ))}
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
  host?: Pick<CardHost, "metricRecipe" | "copyText">;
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
          <MeasureDefinition payload={payload} column={measure} host={host} />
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
