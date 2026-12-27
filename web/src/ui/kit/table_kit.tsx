import { ChevronDownIcon, ChevronUpIcon, EllipsisIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Button, FOCUS_RING } from "#/ui/primitives/button";
import { Menu, MenuPopup, MenuTrigger } from "#/ui/primitives/menu";
import { TableHead } from "#/ui/primitives/table";

export function ListSegmentGroup({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    // biome-ignore lint/a11y/useSemanticElements: 本组是分段按钮而非表单控件，用 fieldset 会让读屏器误报为表单
    <div
      aria-label={label}
      className={cn("flex flex-wrap items-center gap-1 @max-sm/page:gap-0.5", className)}
      data-slot="list-segment-group"
      role="group"
    >
      {children}
    </div>
  );
}

export function ListSegment({
  selected,
  children,
  className,
  ...props
}: React.ComponentProps<"button"> & { selected?: boolean }): React.ReactElement {
  return (
    <button
      aria-pressed={selected}
      className={cn(
        "inline-flex min-h-8 min-w-11 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3 text-caption transition-colors duration-150 pointer-coarse:min-h-10 @max-sm/page:px-2",
        FOCUS_RING,
        selected ? "bg-selected text-ink font-medium" : "bg-transparent text-ink-2 hover:bg-hover",
        className,
      )}
      data-slot="list-segment"
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}

const ROW_MENU_REVEAL = {
  row: "opacity-0 group-hover/row:opacity-100",
  group: "opacity-0 group-hover:opacity-100",
  always: "",
} as const;

/** 菜单随哪个悬停容器显现：表格行、无名 `group` 容器，或常显。 */
export type RowMenuReveal = keyof typeof ROW_MENU_REVEAL;

// 行操作菜单在所属容器悬停、键盘聚焦或菜单展开时显示；粗指针设备上常显。
export function RowMenu({
  label = "更多操作",
  reveal = "row",
  className,
  children,
}: {
  label?: string;
  reveal?: RowMenuReveal;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex justify-end focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100 @max-xl/page:opacity-100",
        ROW_MENU_REVEAL[reveal],
        className,
      )}
      data-reveal={reveal}
      data-slot="row-menu"
    >
      <Menu>
        <MenuTrigger render={<Button aria-label={label} size="icon" variant="tertiary" />}>
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end">{children}</MenuPopup>
      </Menu>
    </div>
  );
}

type SortDir = "asc" | "desc";
export type SortState<K extends string> = { key: K; dir: SortDir } | null;

export function SortableHead<K extends string>({
  label,
  k,
  sort,
  onToggle,
  className,
}: {
  label: string;
  k: K;
  sort: SortState<K>;
  onToggle: (key: K) => void;
  className?: string;
}): React.ReactElement {
  const active = sort?.key === k;
  return (
    <TableHead
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn("group/head pr-1", className)}
    >
      <button
        className={cn("flex w-full cursor-pointer items-center gap-0.5 text-left", FOCUS_RING)}
        onClick={() => onToggle(k)}
        type="button"
      >
        <span className="truncate group-hover/head:text-primary">{label}</span>
        <span aria-hidden="true" className="flex size-3 shrink-0 items-center">
          {active ? (
            sort.dir === "desc" ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronUpIcon className="size-3" />
            )
          ) : null}
        </span>
      </button>
    </TableHead>
  );
}
