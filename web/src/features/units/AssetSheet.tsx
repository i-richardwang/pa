import { ArrowLeftIcon } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { Button, Sheet, SheetHeader, SheetPopup, SheetTitle } from "#/ui/index";
import type { PageProps } from "./asset_page";
import { MetricPage } from "./MetricPage";
import { SourcePage } from "./SourcePage";
import { TermPage } from "./TermPage";
import type { AssetPage, UnitsNavigation } from "./units_model";
import { ViewPage } from "./ViewPage";

const PAGES: Record<AssetPage["kind"], (props: PageProps) => ReactElement> = {
  metric: MetricPage,
  view: ViewPage,
  source: SourcePage,
  term: TermPage,
};

const same = (a: AssetPage, b: AssetPage) => a.kind === b.kind && a.id === b.id;

/**
 * The details of anything in the dictionary, read from top to bottom. Following a reference turns
 * the panel to that thing's own page; the way back stays at the top.
 */
export function AssetSheet({
  root,
  navigation,
  close,
}: {
  root: AssetPage;
  navigation: UnitsNavigation;
  close: () => void;
}): ReactElement {
  const [trail, setTrail] = useState<readonly AssetPage[]>([root]);
  const page = trail.at(-1)!;
  const from = trail.at(-2);
  const heading = useRef<HTMLHeadingElement>(null);
  const turned = useRef(false);

  const copilot = useAgentCopilot();
  const handedOver = useRef(false);
  /** Hands the page over to the agent, whose drawer this modal panel would keep out of reach. */
  function ask(): void {
    copilot.addMention({ kind: page.kind, id: page.id, title: page.title });
    copilot.openCopilot();
    handedOver.current = true;
    close();
  }
  // The shortcut reaches the drawer from here too, and whichever way it went, asking is meant.
  const wasOpen = useRef(copilot.open);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以 AI 助手抽屉的开合为时机
  useEffect(() => {
    if (wasOpen.current !== copilot.open) ask();
  }, [copilot.open]);

  /** How far down each page of the trail was when the reader turned away from it. */
  const left = useRef<readonly number[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const scroller = () => popup.current?.querySelector("[data-slot=scroll-area-viewport]");
  function turn(next: readonly AssetPage[]): void {
    turned.current = true;
    left.current = [...left.current.slice(0, trail.length - 1), scroller()?.scrollTop ?? 0];
    setTrail(next);
  }
  function open(target: AssetPage): void {
    const at = trail.findIndex((visited) => same(visited, target));
    turn(at < 0 ? [...trail, target] : trail.slice(0, at + 1));
  }
  // The control that turned the page is gone with it, so the new heading takes the focus. A page
  // returned to is where it was left, as the reader is often half-way through its references.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以翻页为时机
  useEffect(() => {
    if (!turned.current) return;
    heading.current?.focus();
    scroller()?.scrollTo({ top: left.current[trail.length - 1] ?? 0 });
  }, [page]);

  const Page = PAGES[page.kind];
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
        <SheetHeader className="gap-3 pr-14">
          {from ? (
            <Button
              aria-label={`返回「${from.title}」`}
              className="-ml-2 max-w-full self-start px-2 md:px-2"
              onClick={() => turn(trail.slice(0, -1))}
              size="xs"
              variant="tertiary-subtle"
            >
              <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
              <span className="truncate">{from.title}</span>
            </Button>
          ) : null}
          <SheetTitle className="text-balance leading-6 outline-none" ref={heading} tabIndex={-1}>
            {page.title}
          </SheetTitle>
        </SheetHeader>
        <Page
          ask={copilot.enabled ? ask : undefined}
          from={from}
          id={page.id}
          key={`${page.kind}:${page.id}`}
          navigation={navigation}
          open={open}
        />
      </SheetPopup>
    </Sheet>
  );
}
