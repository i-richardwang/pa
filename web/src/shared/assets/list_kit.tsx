import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { ALL_DOMAINS, useDomainPicker } from "#/shared/domain_picker";
import { groupByDomain } from "#/shared/catalog";
import {
  EmptyPanel,
  ListControlBar,
  ListToolGroup,
  ListControlSearch,
  ListCount,
  ListReset,
  ListPageBody,
  ListScrollBody,
  OpenRow,
  RowOpener,
  RowTitle,
  Table,
  TableCell,
  TableHead,
  Skeleton,
} from "#/ui/index";
import { type QueryProgress, QueryState } from "./QueryState";

/** What every tab of the dictionary takes from the page around it. */
export type TabFrame = {
  keyword: string;
  linked?: { id: string; version?: string; close: () => void };
  onKeyword: (keyword: string) => void;
  panelProps: Record<string, unknown>;
  bookmark?: React.ComponentProps<typeof ListScrollBody>["bookmark"];
};

/** A filter that leaves some rows out, and the way to have them back. */
export type Narrowing = { value: string; active: boolean; clear: () => void };

export type ListContent = {
  frame: TabFrame;
  query: QueryProgress;
  total: number;
  noun: string;
  unit?: string;
  empty?: { text?: string; description?: string; action?: ReactNode };
  narrowing?: Narrowing;
  filter?: ReactNode;
};

export function listState(
  { frame, query, total, noun, empty, narrowing }: ListContent,
  shown: number,
) {
  const searched = frame.keyword.trim() !== "";
  const showAll = () => {
    frame.onKeyword("");
    narrowing?.clear();
  };
  const status =
    query.error || query.isPending ? (
      <QueryState query={query} />
    ) : total === 0 ? (
      <EmptyPanel text={`还没有${noun}`} {...empty} />
    ) : shown === 0 ? (
      <EmptyPanel
        action={<ListReset onReset={showAll} searched={searched} filtered={narrowing?.active} />}
        text={`没有匹配的${noun}`}
      />
    ) : null;
  return {
    status,
    searched,
    showControls: query.isPending || searched || (!query.error && total > 0),
    resetKey: JSON.stringify([frame.keyword.trim(), narrowing?.value]),
  };
}

export function ListTab(props: ListContent & { shown: number; children: ReactNode }): ReactElement {
  const { frame, query, total, shown, noun, unit, filter, children } = props;
  const { status, showControls, resetKey } = listState(props, shown);
  return (
    <ListPageBody className="@container/catalog relative">
      <div
        {...frame.panelProps}
        aria-busy={query.isPending}
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        {showControls && (
          <ListControlBar
            left={
              query.error ? null : query.isPending ? (
                <Skeleton className="mx-2 h-4 w-24" />
              ) : (
                <>
                  {filter && (
                    <ListToolGroup variant="quiet" label={`${noun}筛选`}>
                      {filter}
                    </ListToolGroup>
                  )}
                  <ListCount shown={shown} total={total} unit={unit} />
                </>
              )
            }
            right={
              <ListControlSearch
                searching={query.isPending}
                aria-label={`搜索${noun}`}
                onValueChange={frame.onKeyword}
                placeholder={`搜索${noun}`}
                value={frame.keyword}
              />
            }
          />
        )}
        <ListScrollBody bookmark={frame.bookmark} resetKey={resetKey}>
          {status ?? children}
        </ListScrollBody>
      </div>
    </ListPageBody>
  );
}

const domainOf = (item: { domain?: string }) => item.domain?.trim() || "其他";

/** Narrows a list to one business domain; the choice disappears when there is nothing to choose. */
export function useDomainFilter<T extends { domain?: string }>(
  items: readonly T[] | undefined,
  layout: "compact" | "normal" = "normal",
  selection?: [string, (value: string) => void],
) {
  const local = useState(ALL_DOMAINS);
  const [chosen, setChosen] = selection ?? local;
  const domains = useMemo(() => groupByDomain(items ?? []).map((group) => group.domain), [items]);
  const picker = useDomainPicker(domains, chosen, setChosen, layout === "compact");
  const domain = picker.narrowing.value;
  return {
    ...picker,
    within: (rows: readonly T[]) =>
      domain === ALL_DOMAINS ? rows : rows.filter((item) => domainOf(item) === domain),
  };
}

/** The domain leaves its room to the name on a phone, where the filter above still tells it. */
const DOMAIN_COLUMN = "@max-lg/catalog:hidden";

export function DomainHead(): ReactElement {
  return <TableHead className={DOMAIN_COLUMN}>业务域</TableHead>;
}

export function DomainCell({ domain }: { domain?: string }): ReactElement {
  return (
    <TextCell className={DOMAIN_COLUMN}>
      <span className="block max-w-36 truncate" title={domain}>
        {domainOf({ domain })}
      </span>
    </TextCell>
  );
}

/** The column that takes the width the others leave, so that long names are cut, not the table. */
export function NameHead({ children }: { children: ReactNode }): ReactElement {
  return <TableHead className="w-full">{children}</TableHead>;
}

/** Attributes too minor for a phone. */
export const WIDE_ONLY = "@max-3xl/catalog:hidden";

export function TextCell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <TableCell className={`text-secondary text-xs tabular-nums ${className ?? ""}`}>
      {children}
    </TableCell>
  );
}

/** A name of any length: cut to the column, whole on hover. */
export function LongTextCell({ text }: { text?: string }): ReactElement {
  return (
    <TextCell className={`max-w-60 truncate @5xl/catalog:max-w-80 ${WIDE_ONLY}`}>
      <span title={text}>{text}</span>
    </TextCell>
  );
}

/** An item of the dictionary: its name and what it is, then the columns of the tab. */
export function AssetRow({
  title,
  description,
  current,
  opener,
  mark,
  onOpen,
  children,
}: {
  title: string;
  description?: ReactNode;
  current?: boolean;
  opener?: React.Ref<HTMLButtonElement>;
  /** An exception worth seeing beside the name. */
  mark?: ReactNode;
  onOpen: () => void;
  children?: ReactNode;
}): ReactElement {
  return (
    <OpenRow
      className={
        current ? "bg-selected/70 hover:bg-selected/70 focus-within:bg-selected/70" : undefined
      }
      onOpen={onOpen}
    >
      <TableCell className="w-full max-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <RowTitle
            description={description !== title ? description : undefined}
            title={
              <RowOpener ref={opener} current={current}>
                {title}
              </RowOpener>
            }
          />
          {mark}
        </div>
      </TableCell>
      {children}
    </OpenRow>
  );
}

export function MetricList({ children }: { children: ReactNode }): ReactElement {
  return (
    <Table
      aria-label="指标列表"
      className="border-separate border-spacing-y-0.5 [&_tr]:border-0 [&_td]:h-9 [&_td]:py-1 pointer-coarse:[&_td]:h-11 [&_td:first-child]:rounded-l-2xl [&_td:first-child]:pl-2.5 [&_td:last-child]:rounded-r-2xl [&_td:last-child]:pr-1 [&_th]:pl-2.5 [&_tbody:first-child_th]:pt-1"
    >
      {children}
    </Table>
  );
}
