import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { InboxIcon, SearchIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { dimensionValuesQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  ScrollArea,
} from "#/ui/index";

import { type DimensionDisplayValue, orderDimensionValues } from "./term_helpers";

export type DimensionValuesTarget = {
  dimension: string;
  title: string;
  valueOrder?: ReadonlyArray<string | number | boolean>;
};

function formatValueKey(value: DimensionDisplayValue): string {
  if (value === null) return "null";
  if (typeof value === "object") return `wave:${value.id}`;
  return `scalar:${typeof value}:${String(value)}`;
}

export function DimensionValuesDialog({
  target,
  onClose,
}: {
  target: DimensionValuesTarget | null;
  onClose: () => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={target != null}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{target?.title ?? "维度可选值"}</DialogTitle>
          <DialogDescription className="sr-only">搜索当前权限范围内的维度可选值</DialogDescription>
        </DialogHeader>
        {target ? <ValuesBody key={target.dimension} target={target} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function ValuesBody({ target }: { target: DimensionValuesTarget }): ReactElement {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const valuesQuery = useQuery(
    dimensionValuesQueryOptions({
      dimension: target.dimension,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    }),
  );

  const data = valuesQuery.data;
  const loading = valuesQuery.isFetching;
  const error = errorText(valuesQuery.error);

  const orderedValues = useMemo(
    () => (data ? orderDimensionValues(data.values, target.valueOrder) : []),
    [data, target.valueOrder],
  );

  return (
    <DialogPanel className="flex flex-col gap-3">
      <InputGroup>
        <InputGroupInput
          aria-label="筛选可选值"
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="输入关键词缩小范围"
          type="search"
          value={searchInput}
        />
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
      </InputGroup>

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : !data ? (
        <LoadingMark className="h-64" />
      ) : (
        <div className={loading ? "flex flex-col gap-2 opacity-60" : "flex flex-col gap-2"}>
          {orderedValues.length === 0 ? (
            <EmptyPanel
              className="py-10"
              icon={<InboxIcon />}
              text={
                debouncedSearch
                  ? `没有包含「${debouncedSearch}」的可选值`
                  : "当前权限范围内暂无可选值"
              }
            />
          ) : (
            <ScrollArea className="h-64 rounded-md border border-trans-10" scrollFade>
              <ul className="flex flex-col divide-y divide-trans-10/60 px-3 py-1">
                {orderedValues.map((value) => (
                  <li
                    className="flex items-center justify-between gap-3 py-2 text-primary text-xs"
                    key={formatValueKey(value)}
                  >
                    {value !== null && typeof value === "object" ? (
                      <>
                        <span className="min-w-0 truncate">{value.title}</span>
                        <Badge className="shrink-0 tabular-nums">{value.date}</Badge>
                      </>
                    ) : (
                      <span className="min-w-0 truncate">
                        {value === null ? "（空值）" : String(value)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </ScrollArea>
          )}
          {data.truncated ? (
            <p className="text-secondary text-2xs">
              仅显示前 {orderedValues.length} 项可选值，输入关键词可继续缩小范围。
            </p>
          ) : null}
        </div>
      )}
    </DialogPanel>
  );
}
