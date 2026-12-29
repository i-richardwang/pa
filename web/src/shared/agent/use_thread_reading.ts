import { useLayoutEffect, useRef, useState } from "react";
import type { AgentCopilot } from "./copilot_context";

interface Destination {
  node: HTMLElement;
  above: boolean;
  label: string;
  count: number;
}

export interface ThreadNavigation {
  pending?: Destination;
  reveal: (node: HTMLElement) => void;
  latest?: () => void;
}

function pendingOutside(root: HTMLElement, view: DOMRect): Destination | undefined {
  const proposals = root.querySelectorAll<HTMLElement>('[data-proposal="pending"]');
  const questions = root.querySelectorAll<HTMLElement>("[data-clarification]");
  for (const items of [proposals, questions]) {
    let above: Destination | undefined;
    for (const node of items) {
      const rect = node.getBoundingClientRect();
      // A sliver at either edge doesn't show the reader what needs a decision.
      if (Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top) >= 40) continue;
      const label =
        items === questions
          ? "待选问题"
          : items.length > 1
            ? `${items.length} 项待确认`
            : node.dataset.change === "view.save"
              ? "待确认视图"
              : "待确认提案";
      const target = { node, label, count: items.length, above: rect.top < view.top };
      if (!target.above) return target;
      // Wrap to the first item so three or more proposals can't alternate between the last two.
      above ??= target;
    }
    if (above) return above;
  }
}

interface Anchor {
  node: Element;
  offset: number;
}

/** Descend only into the visible turn. Preserve a paragraph or card, not the pixel
 * distance from the start of a transcript that can wrap very differently when docked. */
function readingAnchor(root: HTMLElement, top: number): Anchor | undefined {
  let block: Element = root;
  while (true) {
    // The thread and Markdown blocks are stacked; avoid measuring every earlier turn.
    const children = block.children;
    let start = 0;
    let end = children.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (children[mid]!.getBoundingClientRect().bottom <= top) start = mid + 1;
      else end = mid;
    }
    const current = children[start];
    if (!current) break;
    block = current;
    if (block.hasAttribute("data-prose")) block = block.firstElementChild ?? block;
    else if (!block.matches("[data-turn], section:has(> [data-proposal], > [data-clarification])"))
      break;
  }
  if (block === root) return;
  return { node: block, offset: block.getBoundingClientRect().top - top };
}

/** Automatic following belongs to this viewport alone. Its own scroll writes must
 * never be mistaken for the reader returning to the end or backing up a single line. */
export function useThreadReading({
  sessionId,
  asking,
  turns,
  failure,
  focusComposer,
}: AgentCopilot) {
  const root = useRef<HTMLDivElement>(null);
  const [navigation, setNavigation] = useState<ThreadNavigation>();
  const begin = useRef<() => void>(undefined);
  const active = !!(turns.length || asking || failure);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 每个会话独立记录阅读位置
  useLayoutEffect(() => {
    const content = root.current;
    const viewport = content?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!active || !viewport || !content) {
      setNavigation(undefined);
      return;
    }
    let mode: "answer" | "end" | "paused" = "answer";
    let anchor: Anchor | undefined;
    let scrollTop = viewport.scrollTop;
    const atEnd = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;
    const update = () => {
      const pending = viewport.clientHeight
        ? pendingOutside(content, viewport.getBoundingClientRect())
        : undefined;
      const latest = atEnd() ? undefined : toEnd;
      setNavigation((previous) =>
        previous?.latest === latest &&
        previous?.reveal === reveal &&
        previous.pending?.node === pending?.node &&
        previous.pending?.above === pending?.above &&
        previous.pending?.label === pending?.label
          ? previous
          : { pending, latest, reveal },
      );
    };
    const pause = () => {
      mode = "paused";
      anchor = readingAnchor(content, viewport.getBoundingClientRect().top);
    };
    const align = (node: Element, offset: number) => {
      viewport.scrollTop +=
        node.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
      scrollTop = viewport.scrollTop;
    };
    const reveal = (node: HTMLElement) => {
      if (!content.contains(node)) return;
      align(node, 12);
      node.focus({ preventScroll: true });
      // Even when the end stops us short, keep this object in place as text arrives above it.
      mode = "paused";
      anchor = {
        node,
        offset: node.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
      };
      update();
    };
    const toEnd = () => {
      mode = "end";
      viewport.scrollTop = viewport.scrollHeight;
      scrollTop = viewport.scrollTop;
      focusComposer();
      update();
    };
    const position = () => {
      if (!viewport.clientHeight) return update();
      // A jump to a card can coincide with its expansion, before the scroll event fires.
      if (viewport.scrollTop !== scrollTop && !atEnd()) pause();
      const answer = content.lastElementChild;
      if (mode === "paused") {
        if (anchor && content.contains(anchor.node)) align(anchor.node, anchor.offset);
        else pause();
      } else if (
        content.contains(document.activeElement) &&
        !document.activeElement?.matches(":disabled")
      ) {
        pause();
      } else if (
        mode === "answer" &&
        answer?.hasAttribute("data-turn") &&
        answer.clientHeight > viewport.clientHeight
      ) {
        align(answer, 0);
        pause();
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
      scrollTop = viewport.scrollTop;
      update();
    };
    const read = () => {
      if (!viewport.clientHeight || viewport.scrollTop === scrollTop) return;
      // A wider layout can shorten the document and clamp its scroll position before
      // ResizeObserver fires. That upward correction isn't a request to follow the end.
      if (mode === "paused" && atEnd() && viewport.scrollTop < scrollTop) return;
      scrollTop = viewport.scrollTop;
      if (atEnd()) mode = "end";
      else pause();
      update();
    };
    const holdDisclosure = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[aria-expanded]:not([aria-haspopup])")
      )
        pause();
    };
    begin.current = () => {
      mode = "answer";
      position();
    };
    position();
    viewport.addEventListener("scroll", read);
    content.addEventListener("click", holdDisclosure, true);
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    resize?.observe(content);
    resize?.observe(viewport);
    const changes = new MutationObserver(update);
    changes.observe(content, {
      subtree: true,
      attributeFilter: ["data-proposal", "data-clarification"],
    });
    return () => {
      begin.current = undefined;
      viewport.removeEventListener("scroll", read);
      content.removeEventListener("click", holdDisclosure, true);
      resize?.disconnect();
      changes.disconnect();
    };
  }, [active, sessionId, focusComposer]);

  useLayoutEffect(() => {
    if (asking !== undefined) begin.current?.();
  }, [asking]);

  return { root, navigation };
}
