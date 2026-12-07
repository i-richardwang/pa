import type * as React from "react";
import { useMemo } from "react";
import { Button } from "#/ui/primitives/button";
import { FrameFooter } from "#/ui/primitives/frame";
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
}): React.ReactElement {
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

  return (
    // FrameFooter 默认 justify-end，内层需 w-full 才能两端对齐。
    <FrameFooter className="pt-2">
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex items-center gap-2 whitespace-nowrap">
          <p className="text-secondary text-xs">查看</p>
          <Select
            items={ranges}
            onValueChange={(v) => {
              if (typeof v === "number") onOffset((v - 1) * size);
            }}
            value={pageIndex + 1}
          >
            <SelectTrigger aria-label="选择记录区间" className="w-auto" size="sm">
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
          <p className="text-secondary text-xs">
            共 <strong className="font-book text-primary">{total}</strong> 条
          </p>
        </div>
        <Pagination className="justify-end">
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                className="sm:*:[svg]:hidden"
                render={
                  <Button
                    disabled={pageIndex <= 0}
                    onClick={() => onOffset((pageIndex - 1) * size)}
                    variant="secondary"
                  />
                }
              />
            </PaginationItem>
            <PaginationItem>
              <PaginationNext
                className="sm:*:[svg]:hidden"
                render={
                  <Button
                    disabled={pageIndex >= pageCount - 1}
                    onClick={() => onOffset((pageIndex + 1) * size)}
                    variant="secondary"
                  />
                }
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </FrameFooter>
  );
}
