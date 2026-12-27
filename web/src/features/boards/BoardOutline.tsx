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
  for (const tile of root?.querySelectorAll<HTMLElement>("[data-board-grid] > section") ?? []) {
    if (tile.dataset.contentKind === "artifact") {
      const title = tile.getAttribute("aria-label");
      if (title) result.push({ key: tile.id, target: tile, title, depth: 0, view: true });
      continue;
    }
    for (const [index, target] of tile.querySelectorAll<HTMLElement>("h3,h4,h5,h6").entries()) {
      const title = target.textContent?.trim();
      if (!title) continue;
      result.push({
        key: `${tile.id}-${index}`,
        target,
        title,
        depth: Number(target.tagName.slice(1)) - 3,
        view: false,
      });
    }
  }
  return result;
}

export function BoardOutline({ root }: { root: RefObject<HTMLElement | null> }) {
  const [items, setItems] = useState<Entry[]>([]);
  useLayoutEffect(() => {
    setItems(entries(root.current));
  }, [root]);
  if (!items.length) return null;
  const firstLevel = Math.min(...items.filter((item) => !item.view).map((item) => item.depth));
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
      <MenuPopup width="medium" align="end">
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
              className="flex min-w-0 items-center gap-2"
              style={{ paddingInlineStart: view ? 0 : (depth - firstLevel) * 12 }}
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
