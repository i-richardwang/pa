import type * as React from "react";
import { useMemo, useRef } from "react";
import { Button } from "#/ui/primitives/button";

import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from "#/ui/primitives/pagination";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/primitives/select";

export const DEFAULT_PAGE_SIZE = 20;

const ICON_ONLY = "*:[span]:hidden *:[svg]:m-0";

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
      <div className="flex items-center gap-1">
        <Select
          items={ranges}
          onValueChange={(v) => {
            if (typeof v === "number") turnTo(v - 1);
          }}
          value={pageIndex + 1}
        >
          <SelectTrigger aria-label="选择记录区间" className="w-auto tabular-nums" variant="ghost">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {ranges.map((r) => (
              <SelectItem key={r.value} value={r.value}>
                {r.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Pagination className="w-auto">
          <PaginationContent className="gap-0">
            <PaginationItem>
              <PaginationPrevious
                className={ICON_ONLY}
                render={
                  <Button
                    disabled={pageIndex <= 0}
                    onClick={() => turnTo(pageIndex - 1)}
                    size="icon"
                    variant="tertiary"
                  />
                }
              />
            </PaginationItem>
            <PaginationItem>
              <PaginationNext
                className={ICON_ONLY}
                render={
                  <Button
                    disabled={pageIndex >= pageCount - 1}
                    onClick={() => turnTo(pageIndex + 1)}
                    size="icon"
                    variant="tertiary"
                  />
                }
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </footer>
  );
}
