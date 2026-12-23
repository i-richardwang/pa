import { type CrystalBoxPayload, TRUST_BADGE_LABEL, type TrustBadge } from "@pa/kernel/protocol";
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
  ShieldCheck,
  Split,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { periodText } from "../compiler/period.ts";
import { ActionButton, type Disclosure } from "./ActionButton.tsx";
import { CaliberDrawer } from "./CaliberDrawer.tsx";
import { CardMenu, type MenuEntry } from "./CardMenu.tsx";
import { CardPopup } from "./CardPopup.tsx";
import { IconButton } from "./IconButton.tsx";
import { observeElementSize } from "../theme/element_size.ts";
import { LoadingMark } from "./LoadingMark.tsx";
import { TRUST } from "./trust.ts";

/** A title, marked only where the result is not of the official caliber. */
export function CardTitle({ title, badge }: { title: string; badge: TrustBadge }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <h2
        className="line-clamp-4 min-w-0 break-words font-medium text-lg text-primary leading-7"
        title={title}
      >
        {title}
      </h2>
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

/** What the card is about, on two lines; a longer text opens where it stands. */
function Description({ children }: { children: string }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const el = text.current;
    if (!el || open) return;
    return observeElementSize(el, () => setCut(el.scrollHeight > el.clientHeight + 1));
  }, [open]);
  return (
    <div className="relative max-w-[88ch] text-secondary text-xs leading-5">
      <p ref={text} className={open ? "inline" : "line-clamp-2"}>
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

type Action = MenuEntry & {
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
  attribution,
  children,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  fullscreen: boolean;
  onToggleFullscreen?: () => void;
  /** Present while the table is on stage and the host can write to the clipboard. */
  onCopyTable?: () => void;
  /** The attribution panel of a card that can be explained. */
  attribution?: Disclosure & { toggle: () => void };
  /** What else is said about the result, along with its description. */
  children?: ReactNode;
}) {
  const action = (key: string, label: string, icon: ReactNode, onSelect?: () => void) =>
    onSelect ? [{ key, label, icon, onSelect, disabled: host.busy }] : [];
  const actions: Action[] = [
    ...action(
      "explain",
      attribution?.open ? "收起归因" : "归因拆解",
      <Split />,
      attribution?.toggle,
    ).map((entry) => ({ ...entry, disclosure: attribution })),
    ...action("pin", "添加到看板", <LayoutDashboard />, host.pinToBoard),
    ...action("save", "存为视图", <BookmarkPlus />, host.saveView),
    ...action("crystallize", "存为官方指标", <ShieldCheck />, host.crystallize),
    ...action("copy", "复制表格", <Copy />, onCopyTable).map((entry) => ({
      ...entry,
      passing: true,
    })),
    ...action("export", "导出 CSV", <Download />, host.exportCsv),
  ];
  const named = actions.filter(({ passing }) => !passing).slice(0, NAMED_ACTIONS);
  const others = actions.filter((entry) => !named.includes(entry));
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
          <CardTitle title={payload.title} badge={payload.trust_badge} />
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
          {others.length > 0 && others.every(({ passing }) => passing) ? (
            others.map(({ key, label, icon, onSelect, disabled }) => (
              <IconButton key={key} label={label} onClick={onSelect} disabled={disabled}>
                {icon}
              </IconButton>
            ))
          ) : others.length > 0 ? (
            <CardMenu
              label="更多操作"
              title="更多操作"
              align="end"
              className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4"
              trigger={<Ellipsis />}
              entries={others}
            />
          ) : null}
          {onToggleFullscreen && (
            <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
              {fullscreen ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        </div>
        {(payload.description || children) && (
          <div className="order-1 w-full space-y-1">
            {payload.description && <Description>{payload.description}</Description>}
            {children}
          </div>
        )}
      </div>
    </header>
  );
}

/** Marks of governance that changed what is shown; nothing when the result is whole. */
export function GovernanceNotes({
  payload,
  starred = [],
}: {
  payload: CrystalBoxPayload;
  /** The clocks the chart on stage marks with a star. */
  starred?: readonly string[];
}) {
  const suppressed = payload.meta.suppressed_cell_count;
  const censored = payload.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0);
  const censorHidden = payload.meta.censored_counts.some((c) => c.suppressed);
  if (suppressed === 0 && censored === 0 && !censorHidden && starred.length === 0) return null;
  const note = "inline-flex items-center gap-1";
  return (
    <p className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-secondary">
      {suppressed > 0 && (
        <span className={note} data-governance="suppressed">
          <LockKeyhole className="size-3 shrink-0" />
          已按最小样本量隐藏 {suppressed} 个单元格
        </span>
      )}
      {starred.length > 0 && (
        <span data-governance="starred">
          * {starred.map(periodText).join("、")} 观察窗未满，数值仍会变化
        </span>
      )}
      {censored > 0 && (
        <span className={note} data-governance="censored">
          已排除 {censored} 条未满观察窗样本
        </span>
      )}
      {censorHidden && (
        <span className={note} data-governance="censored">
          少于最小样本量的未满观察窗样本数已隐藏
        </span>
      )}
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

export function TileCaliber({ payload }: { payload: CrystalBoxPayload }) {
  return (
    <CardPopup
      title="口径说明"
      className="grid size-7 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus"
      label="口径说明"
      wide
      trigger={<Info className="size-4" />}
    >
      <CaliberDrawer payload={payload} expanded />
    </CardPopup>
  );
}
