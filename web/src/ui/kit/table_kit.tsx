import { ChevronDownIcon, ChevronUpIcon, EllipsisIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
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
      className={cn("flex flex-wrap items-center gap-1", className)}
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
        "inline-flex h-9 min-w-[46px] items-center justify-center whitespace-nowrap rounded-full px-3.5 pb-0.5 md:h-8 md:min-w-[40px] md:cursor-pointer md:rounded-md md:px-[9px]",
        FOCUS_RING,
        selected
          ? "bg-trans-5 text-primary"
          : "bg-transparent text-secondary active:hover:bg-trans-5 md:hover:bg-trans-5",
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

const DAYS_RANGES = [7, 30, 90] as const;

export function DaysRangeChips({
  days,
  onDays,
}: {
  days: number;
  onDays: (days: number) => void;
}): React.ReactElement {
  return (
    <ListSegmentGroup label="时间范围">
      {DAYS_RANGES.map((r) => (
        <ListSegment key={r} onClick={() => onDays(r)} selected={days === r}>
          近 {r} 天
        </ListSegment>
      ))}
    </ListSegmentGroup>
  );
}

export function ResourceName({
  href,
  onClick,
  children,
  className,
}: {
  href: string;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <a
      className={cn(
        "inline-flex min-w-0 max-w-full items-center font-normal text-primary transition-colors duration-150",
        className,
      )}
      href={href}
      onClick={onClick}
    >
      <span className="truncate">{children}</span>
    </a>
  );
}

const ROW_MENU_REVEAL = {
  row: "opacity-0 group-hover/row:opacity-100",
  tile: "opacity-0 group-hover/tile:opacity-100",
  group: "opacity-0 group-hover:opacity-100",
  always: "",
} as const;

/** 菜单随哪个悬停容器显现：表格行、看板卡片（`group/tile`）、无名 `group` 容器，或常显。 */
export type RowMenuReveal = keyof typeof ROW_MENU_REVEAL;

// 行操作菜单在所属容器悬停、键盘聚焦或菜单展开时显示；粗指针设备上常显。
export function RowMenu({
  label = "更多操作",
  reveal = "row",
  children,
}: {
  label?: string;
  reveal?: RowMenuReveal;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex justify-end focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100",
        ROW_MENU_REVEAL[reveal],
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

export type SortDir = "asc" | "desc";
export type SortState<K extends string> = { key: K; dir: SortDir } | null;

// accessors 须保持稳定引用（如模块级常量），否则每次渲染都会触发重排。
export function useTableSort<T, K extends string>(
  rows: readonly T[] | undefined,
  accessors: Record<K, (row: T) => string | number | null | undefined>,
): { rows: T[]; sort: SortState<K>; toggle: (key: K) => void } {
  const [sort, setSort] = useState<SortState<K>>(null);
  const sorted = useMemo(() => {
    const list = [...(rows ?? [])];
    if (!sort) return list;
    const get = accessors[sort.key];
    const flip = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * flip;
      return String(va).localeCompare(String(vb), "zh-Hans-CN") * flip;
    });
  }, [rows, sort, accessors]);
  function toggle(key: K): void {
    setSort((s) =>
      s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    );
  }
  return { rows: sorted, sort, toggle };
}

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
