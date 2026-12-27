import { ChartColumnIcon, ListIcon } from "lucide-react";
import { type RefObject, useLayoutEffect, useState } from "react";
import { HeaderTextAction, Magpie, Menu, MenuItem, MenuPopup, MenuTrigger } from "#/ui/index";

interface Entry {
  key: string;
  target: HTMLElement;
  title: string;
  depth: number;
  view: boolean;
}

/** Only the reader's visible labels and rendered Markdown headings belong in the outline. */
function entries(root: HTMLElement | null): Entry[] {
  const result: Entry[] = [];
  let level: number | undefined;
  for (const tile of root?.querySelectorAll<HTMLElement>("[data-board-grid] > section") ?? []) {
    if (tile.dataset.contentKind === "artifact") {
      const title = tile.getAttribute("aria-label");
      if (title)
        result.push({
          key: tile.id,
          target: tile,
          title,
          depth: level === undefined ? 0 : level + 1,
          view: true,
        });
      continue;
    }
    for (const [index, target] of tile.querySelectorAll<HTMLElement>("h3,h4,h5,h6").entries()) {
      const title = target.textContent?.trim();
      if (!title) continue;
      level = Number(target.tagName.slice(1)) - 3;
      result.push({
        key: `${tile.id}-${index}`,
        target,
        title,
        depth: level,
        view: false,
      });
    }
  }
  const top = Math.min(...result.map((entry) => entry.depth));
  for (const entry of result) entry.depth -= top;
  return result;
}

export function BoardOutline({ root }: { root: RefObject<HTMLElement | null> }) {
  const [items, setItems] = useState<Entry[]>([]);
  useLayoutEffect(() => {
    setItems(entries(root.current));
  }, [root]);
  if (!items.length) return null;

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) setItems(entries(root.current));
      }}
    >
      <MenuTrigger
        render={
          <HeaderTextAction compact aria-label="目录" icon={<ListIcon aria-hidden="true" />} />
        }
      >
        目录
      </MenuTrigger>
      <MenuPopup
        width="large"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="max-w-[calc(100vw-24px)]"
        aria-label="报告目录"
      >
        {items.map(({ key, target, title, view, depth }) => (
          <MenuItem
            key={key}
            onClick={() => {
              requestAnimationFrame(() => {
                if (!target.isConnected) return;
                target.tabIndex = -1;
                target.focus({ preventScroll: true });
                target.scrollIntoView({ block: "start" });
              });
            }}
          >
            <span
              className={
                view
                  ? "flex min-w-0 items-center gap-2 text-secondary"
                  : "flex min-w-0 font-medium text-primary"
              }
              style={{ paddingInlineStart: depth * 14 }}
            >
              {view ? (
                <ChartColumnIcon aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
              ) : null}
              <Magpie.Truncate lines={2}>{title}</Magpie.Truncate>
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
