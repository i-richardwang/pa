import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { groupByDomain } from "#/shared/catalog";
import {
  Button,
  EmptyPanel,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  Magpie,
  OpenRow,
  RowOpener,
  RowTitle,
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
  children: ReactNode;
}): ReactElement {
  const searched = frame.keyword.trim() !== "";
  const showAll = () => {
    frame.onKeyword("");
    narrowing?.clear();
  };
  return (
    <ListPageBody className="@container/catalog relative">
      {!query.error && (query.isPending || total > 0 || searched) ? (
        <ListControlBar
          left={
            query.isPending ? (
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
              aria-label="搜索指标字典"
              onValueChange={frame.onKeyword}
              placeholder={`搜索${noun}`}
              value={frame.keyword}
            />
          }
        />
      ) : null}
      <ListScrollBody className={floating ? "pb-20" : undefined}>
        <div aria-busy={query.isPending} className="outline-none" {...frame.panelProps}>
          {query.error || query.isPending ? (
            <QueryState query={query} />
          ) : total === 0 ? (
            <EmptyPanel text={`还没有${noun}`} {...empty} />
          ) : shown === 0 ? (
            <EmptyPanel
              action={
                <Button onClick={showAll} variant="secondary">
                  {!searched ? "查看全部" : narrowing?.active ? "清除搜索和筛选" : "清空搜索"}
                </Button>
              }
              text={`没有匹配的${noun}`}
            />
          ) : (
            children
          )}
        </div>
      </ListScrollBody>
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
  mark,
  onOpen,
  children,
}: {
  title: string;
  description?: string;
  selected?: boolean;
  /** An exception worth seeing beside the name. */
  mark?: ReactNode;
  onOpen: () => void;
  children?: ReactNode;
}): ReactElement {
  return (
    <OpenRow
      className={selected ? "bg-selected hover:bg-selected focus-within:bg-selected" : undefined}
      onOpen={onOpen}
    >
      <TableCell className="w-full max-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <RowTitle
            description={description !== title ? description : undefined}
            title={<RowOpener>{title}</RowOpener>}
          />
          {mark}
        </div>
      </TableCell>
      {children}
    </OpenRow>
  );
}
