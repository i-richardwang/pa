import { ChevronDownIcon, ChevronUpIcon, EllipsisIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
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
        "pa-focus inline-flex h-8 min-w-10 cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-[9px] pb-0.5 text-sm transition-colors duration-150",
        selected ? "bg-pa-surface text-pa-fg" : "bg-transparent text-pa-muted hover:bg-pa-surface",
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
        "inline-flex min-w-0 max-w-full items-center font-normal text-pa-fg text-sm transition-colors duration-150",
        className,
      )}
      href={href}
      onClick={onClick}
    >
      <span className="truncate">{children}</span>
    </a>
  );
}

export function RowMenu({
  label = "更多操作",
  children,
}: {
  label?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={label}
            className="rounded-xl text-pa-fg hover:bg-pa-surface hover:text-pa-fg data-pressed:bg-pa-surface md:rounded-md [&_svg]:mx-0 [&_svg]:size-4"
            size="icon-sm"
            variant="subtle"
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end">{children}</MenuPopup>
    </Menu>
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
      className={cn("group/head p-0", className)}
    >
      <button
        className="flex h-8 w-full cursor-pointer items-center gap-1 p-2 text-left transition-colors duration-150"
        onClick={() => onToggle(k)}
        type="button"
      >
        {label}
        <span aria-hidden="true" className={active ? "" : "invisible group-hover/head:visible"}>
          {active && sort.dir === "desc" ? (
            <ChevronDownIcon className="size-3" />
          ) : (
            <ChevronUpIcon className="size-3" />
          )}
        </span>
      </button>
    </TableHead>
  );
}
