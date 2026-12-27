import { ArrowLeftIcon, BookOpenTextIcon } from "lucide-react";
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEscape } from "#/shared/use_escape";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { Button, Sheet, SheetHeader, SheetPopup, SheetTitle } from "#/ui/index";
import type { PageProps } from "./asset_page";
import { MetricPage } from "./MetricPage";
import { SourcePage } from "./SourcePage";
import { TermPage } from "./TermPage";
import { type AssetPage, pageKey, type UnitsNavigation } from "./units_model";
import { ViewPage } from "./ViewPage";

const PAGES: Record<AssetPage["kind"], (props: PageProps) => ReactElement> = {
  metric: MetricPage,
  view: ViewPage,
  source: SourcePage,
  term: TermPage,
};

/**
 * The details of anything in the dictionary, read from top to bottom. Following a reference turns
 * the panel to that thing's own page; the way back stays at the top.
 */
export function AssetSheet({
  inline,
  readerRef,
  onRead,
  root,
  navigation,
  close,
}: {
  readerRef?: React.RefObject<HTMLDivElement | null>;
  onRead?: () => void;
  inline?: "split" | "single";
  root: AssetPage;
  navigation: UnitsNavigation;
  close: () => void;
}): ReactElement {
  const [trail, setTrail] = useState<readonly AssetPage[]>([root]);
  const [expanded, setExpanded] = useState(!inline);
  const page = trail.at(-1)!;
  const from = trail.at(-2);
  const heading = useRef<HTMLHeadingElement>(null);
  const turned = useRef(false);

  const copilot = useAgentCopilot();
  const handedOver = useRef(false);
  /** Hands the page over to the agent, whose drawer this modal panel would keep out of reach. */
  function ask(): void {
    copilot.addMention(page);
    copilot.openCopilot();
    if (inline) return;
    handedOver.current = true;
    close();
  }
  // The shortcut reaches the drawer from here too, and whichever way it went, asking is meant.
  const wasOpen = useRef(copilot.open);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以 AI 助手抽屉的开合为时机
  useEffect(() => {
    if (!inline && !wasOpen.current && copilot.open) ask();
    wasOpen.current = copilot.open;
  }, [copilot.open]);

  /** How far down each page of the trail was when the reader turned away from it. */
  const left = useRef<readonly number[]>([]);
  const localPopup = useRef<HTMLDivElement>(null);
  const popup = readerRef ?? localPopup;
  const scroller = () => popup.current?.querySelector("[data-slot=scroll-area-viewport]");
  function turn(next: readonly AssetPage[]): void {
    turned.current = true;
    left.current = [...left.current.slice(0, trail.length - 1), scroller()?.scrollTop ?? 0];
    setTrail(next);
  }
  function open(target: AssetPage): void {
    const at = trail.findIndex((visited) => pageKey(visited) === pageKey(target));
    turn(at < 0 ? [...trail, target] : trail.slice(0, at + 1));
  }
  // The control that turned the page is gone with it, so the new heading takes the focus. A page
  // returned to is where it was left, as the reader is often half-way through its references.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以翻页为时机
  useLayoutEffect(() => {
    if (!turned.current) return;
    (heading.current ?? popup.current)?.focus({ preventScroll: true });
    scroller()?.scrollTo({ top: left.current[trail.length - 1] ?? 0 });
  }, [page]);

  const Page = PAGES[page.kind];
  function back() {
    if (from) turn(trail.slice(0, -1));
    else close();
  }
  useEscape(!!inline, () => {
    if (inline === "single" || popup.current?.contains(document.activeElement)) back();
  });

  const body = (
    <Page
      inlineTitle={inline ? page.title : undefined}
      ask={copilot.enabled ? ask : undefined}
      graph={{ expanded, toggle: () => setExpanded((value) => !value) }}
      id={page.id}
      key={pageKey(page)}
      navigation={navigation}
      open={open}
      version={page.kind === "metric" ? page.version : undefined}
    />
  );
  const previous =
    from || inline === "single" ? (
      <Button
        aria-label={from ? `返回「${from.title}」` : "返回指标列表"}
        className="-ml-2 max-w-[calc(100%-2rem)] px-2"
        onClick={back}
        size="xs"
        variant="tertiary-subtle"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
        <span className="truncate">{from?.title ?? "指标列表"}</span>
      </Button>
    ) : null;
  if (inline)
    return (
      <section
        aria-label="指标详情"
        data-slot="metric-reader"
        tabIndex={-1}
        onFocusCapture={onRead}
        onClickCapture={onRead}
        ref={popup}
        className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${inline === "split" ? "[&_[data-slot=sheet-panel]]:pt-1" : "-mx-4"}`}
      >
        <header
          className={
            inline === "split"
              ? "flex min-h-titlebar shrink-0 flex-wrap items-center gap-2 pl-6 pr-16"
              : "flex flex-col items-start gap-1.5 px-6 pt-1 empty:hidden"
          }
        >
          {previous ??
            (inline === "split" && (
              <span className="flex items-center gap-2 text-secondary">
                <BookOpenTextIcon aria-hidden="true" className="size-4" />
                指标详情
              </span>
            ))}
          {page.kind !== "metric" ? (
            <h2
              className="wrap-anywhere text-balance text-title font-medium leading-6 outline-none"
              tabIndex={-1}
              ref={heading}
            >
              {page.title}
            </h2>
          ) : null}
        </header>
        {body}
      </section>
    );
  return (
    <Sheet onOpenChange={(next) => !next && close()} open>
      <SheetPopup
        className="sm:max-w-3xl"
        // Handed over, the focus belongs to the drawer's composer rather than to the opener.
        finalFocus={() => !handedOver.current}
        initialFocus={heading}
        ref={popup}
        side="right"
      >
        <SheetHeader className="gap-1.5">
          {previous}
          <SheetTitle
            className="wrap-anywhere text-balance leading-6 outline-none"
            ref={heading}
            tabIndex={-1}
          >
            {page.title}
          </SheetTitle>
        </SheetHeader>
        {body}
      </SheetPopup>
    </Sheet>
  );
}
