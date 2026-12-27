import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { groupByDomain } from "#/shared/catalog";
import {
  EmptyPanel,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListReset,
  ListPageBody,
  ListScrollBody,
  Magpie,
  OpenRow,
  RowOpener,
  RowTitle,
  Table,
  TableCell,
  TableHead,
} from "#/ui/index";
import { type QueryProgress, QueryState } from "./QueryState";

/** What every tab of the dictionary takes from the page around it. */
export type TabFrame = {
  keyword: string;
  onKeyword: (keyword: string) => void;
  panelProps: Record<string, unknown>;
};

/** A filter that leaves some rows out, and the way to have them back. */
export type Narrowing = { active: boolean; clear: () => void };

/**
 * One tab: the shared search and its own filter over a table. Whatever stands in for the table is
 * decided here for every tab alike: loading, a failure, nothing matching, or nothing yet, which
 * leaves nothing to search either.
 */
export function ListTab({
  frame,
  query,
  total,
  shown,
  noun,
  unit,
  empty,
  narrowing,
  filter,
  floating,
  reader,
  single,
  browsing,
  children,
}: {
  frame: TabFrame;
  query: QueryProgress;
  /** Rows there are, and rows left by the search and the filter. */
  total: number;
  shown: number;
  /** What the rows are, for the sentences that say there are none. */
  noun: string;
  unit?: string;
  /** What to say, and to offer, before the first row exists. */
  empty?: { text?: string; description?: string; action?: ReactNode };
  narrowing?: Narrowing;
  filter?: ReactNode;
  /** Stays above the rows. */
  floating?: ReactNode;
  reader?: ReactNode;
  single?: boolean;
  browsing?: boolean;
  children: ReactNode;
}): ReactElement {
  const searched = frame.keyword.trim() !== "";
  const showAll = () => {
    frame.onKeyword("");
    narrowing?.clear();
  };
  return (
    <ListPageBody className="@container/catalog relative">
      <div
        {...frame.panelProps}
        aria-busy={query.isPending}
        className="flex min-h-0 flex-1 outline-none"
      >
        <div
          className={
            single
              ? "hidden"
              : browsing && total > 0
                ? "flex min-h-0 min-w-0 flex-1 flex-col @min-[800px]/page:flex-none @min-[800px]/page:w-[35%] @min-[800px]/page:pr-5"
                : "flex min-h-0 min-w-0 flex-1 flex-col"
          }
        >
          <div className={browsing ? "@container/page" : "contents"}>
            {query.isPending || searched || (!query.error && total > 0) ? (
              <ListControlBar
                left={
                  query.error ? null : query.isPending ? (
                    <Magpie.Skeleton className="mx-2 h-4 w-24" />
                  ) : (
                    <>
                      {filter}
                      <span
                        aria-live="polite"
                        className="px-2 text-secondary text-xs tabular-nums whitespace-nowrap"
                      >
                        {shown === total ? shown : `${shown} / ${total}`} {unit ?? "项"}
                      </span>
                    </>
                  )
                }
                right={
                  <ListControlSearch
                    searching={query.isPending}
                    aria-label={browsing !== undefined ? "搜索指标字典" : `搜索${noun}`}
                    onValueChange={frame.onKeyword}
                    placeholder={`搜索${noun}`}
                    value={frame.keyword}
                  />
                }
              />
            ) : null}
          </div>
          <ListScrollBody className={floating ? "pb-20" : undefined}>
            {query.error || query.isPending ? (
              <QueryState query={query} />
            ) : total === 0 ? (
              <EmptyPanel text={`还没有${noun}`} {...empty} />
            ) : shown === 0 ? (
              <EmptyPanel
                action={
                  <ListReset onReset={showAll} searched={searched} filtered={narrowing?.active} />
                }
                text={`没有匹配的${noun}`}
              />
            ) : (
              children
            )}
          </ListScrollBody>
        </div>
        {reader}
      </div>
      {floating ? (
        <div className="pointer-events-none absolute inset-x-2 bottom-5 flex justify-center">
          {floating}
        </div>
      ) : null}
    </ListPageBody>
  );
}

const EVERY_DOMAIN = "";
const domainOf = (item: { domain?: string }) => item.domain?.trim() || "其他";

/** Narrows a list to one business domain; the choice disappears when there is nothing to choose. */
export function useDomainFilter<T extends { domain?: string }>(
  items: readonly T[] | undefined,
): { control: ReactNode; narrowing: Narrowing; within: (rows: readonly T[]) => readonly T[] } {
  const [chosen, setChosen] = useState(EVERY_DOMAIN);
  const domains = useMemo(() => groupByDomain(items ?? []).map((group) => group.domain), [items]);
  const domain = domains.includes(chosen) ? chosen : EVERY_DOMAIN;
  return {
    control:
      domains.length > 1 ? (
        <ListControlCategory
          aria-label="业务域"
          onValueChange={setChosen}
          options={[
            { value: EVERY_DOMAIN, label: "全部业务域" },
            ...domains.map((name) => ({ value: name, label: name })),
          ]}
          value={domain}
        />
      ) : null,
    narrowing: { active: domain !== EVERY_DOMAIN, clear: () => setChosen(EVERY_DOMAIN) },
    within: (rows) =>
      domain === EVERY_DOMAIN ? rows : rows.filter((item) => domainOf(item) === domain),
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
  selected,
  current,
  mark,
  onOpen,
  children,
}: {
  title: string;
  description?: string;
  selected?: boolean;
  current?: boolean;
  /** An exception worth seeing beside the name. */
  mark?: ReactNode;
  onOpen: () => void;
  children?: ReactNode;
}): ReactElement {
  return (
    <OpenRow
      className={selected || current ? "bg-hover hover:bg-hover focus-within:bg-hover" : undefined}
      onOpen={onOpen}
    >
      <TableCell className="w-full max-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <RowTitle
            description={description !== title ? description : undefined}
            title={<RowOpener current={current}>{title}</RowOpener>}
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
      className="border-separate border-spacing-y-0.5 [&_tr]:border-0 [&_td]:py-1.5 [&_td:first-child]:rounded-l-lg [&_td:last-child]:rounded-r-lg"
    >
      {children}
    </Table>
  );
}
