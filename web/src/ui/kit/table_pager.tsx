import type * as React from "react";
import { useMemo, useRef } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

export const DEFAULT_PAGE_SIZE = 20;

export function TablePager({
  total,
  offset,
  onOffset,
  pageSize = DEFAULT_PAGE_SIZE,
}: {
  total: number;
  offset: number;
  onOffset: (offset: number) => void;
  pageSize?: number;
}): React.ReactElement | null {
  const footer = useRef<HTMLElement>(null);
  const size = Math.max(Math.trunc(pageSize), 1);
  const pageCount = Math.max(Math.ceil(total / size), 1);
  const pageIndex = Math.min(Math.max(Math.floor(offset / size), 0), pageCount - 1);
  const ranges = useMemo(
    () =>
      Array.from({ length: pageCount }, (_, i) => ({
        label: total === 0 ? "0" : `${i * size + 1}-${Math.min((i + 1) * size, total)}`,
        value: i + 1,
      })),
    [pageCount, size, total],
  );

  /** The pager sits below the rows: another page is read from its top. */
  function turnTo(page: number): void {
    onOffset(page * size);
    footer.current?.closest('[data-slot="list-scroll-body"]')?.scrollTo({ top: 0 });
  }

  if (pageCount === 1) return null;
  return (
    <footer
      ref={footer}
      className="flex shrink-0 items-center justify-between gap-2 px-2 pt-2 text-xs"
    >
      <p className="whitespace-nowrap text-secondary tabular-nums">共 {total} 条</p>
      <nav aria-label="分页" className="flex items-center gap-1">
        <Magpie.Select
          options={ranges}
          aria-label="选择记录区间"
          variant="quiet"
          className="tabular-nums"
          value={pageIndex + 1}
          onValueChange={(page) => turnTo(page - 1)}
        />
        <Magpie.IconButton
          label="上一页"
          icon={<ChevronLeftIcon />}
          disabled={pageIndex <= 0}
          onClick={() => turnTo(pageIndex - 1)}
        />
        <Magpie.IconButton
          label="下一页"
          icon={<ChevronRightIcon />}
          disabled={pageIndex >= pageCount - 1}
          onClick={() => turnTo(pageIndex + 1)}
        />
      </nav>
    </footer>
  );
}
