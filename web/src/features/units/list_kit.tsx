import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { groupByDomain } from "#/shared/catalog";
import {
  Badge,
  Button,
  EmptyPanel,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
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
  /** Counts the rows where a filter would stand, for a tab without one. */
  unit?: string;
  /** What to say, and to offer, before the first row exists. */
  empty?: { text?: string; description?: string; action?: ReactNode };
  narrowing?: Narrowing;
  filter?: ReactNode;
  /** Stays above the rows. */
  floating?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const loaded = !query.isPending && !query.error;
  const searched = frame.keyword.trim() !== "";
  const showAll = () => {
    frame.onKeyword("");
    narrowing?.clear();
  };
  return (
    <ListPageBody className="relative">
      {query.isPending || total > 0 ? (
        <ListControlBar
          left={
            total === 0
              ? null
              : unit
                ? shown > 0 && (
                    <span className="px-2 text-secondary text-xs tabular-nums">
                      {shown} {unit}
                    </span>
                  )
                : filter
          }
          right={
            <ListControlSearch
              aria-label="搜索指标字典"
              onValueChange={frame.onKeyword}
              value={frame.keyword}
            />
          }
        />
      ) : null}
      <ListScrollBody className={floating ? "pb-20" : undefined}>
        <div className="outline-none" {...frame.panelProps}>
          {query.error ? (
            <QueryState query={query} />
          ) : total === 0 ? (
            loaded ? (
              <EmptyPanel text={`还没有${noun}`} {...empty} />
            ) : (
              <QueryState query={query} />
            )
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
        <div className="pointer-events-none absolute inset-x-4 bottom-8 flex justify-center">
          {floating}
        </div>
      ) : null}
    </ListPageBody>
  );
}

const EVERY_DOMAIN = "全部业务域";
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
            { value: EVERY_DOMAIN, label: EVERY_DOMAIN },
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
const DOMAIN_COLUMN = "max-sm:hidden";

export function DomainHead(): ReactElement {
  return <TableHead className={DOMAIN_COLUMN}>业务域</TableHead>;
}

export function DomainCell({ domain }: { domain?: string }): ReactElement {
  return (
    <TableCell className={DOMAIN_COLUMN}>
      <Badge>{domainOf({ domain })}</Badge>
    </TableCell>
  );
}

/** The column that takes the width the others leave, so that long names are cut, not the table. */
export function NameHead({ children }: { children: ReactNode }): ReactElement {
  return <TableHead className="w-full">{children}</TableHead>;
}

/** Attributes too minor for a phone. */
export const WIDE_ONLY = "max-lg:hidden";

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
    <TextCell className={`max-w-72 truncate xl:max-w-96 2xl:max-w-md ${WIDE_ONLY}`}>
      <span title={text}>{text}</span>
    </TextCell>
  );
}

/** An item of the dictionary: its name and what it is, then the columns of the tab. */
export function AssetRow({
  title,
  description,
  lead,
  mark,
  onOpen,
  children,
}: {
  title: string;
  description?: string;
  /** A control of the row in front of its name; a click on it does not open the row. */
  lead?: ReactNode;
  /** An exception worth seeing beside the name. */
  mark?: ReactNode;
  onOpen: () => void;
  children?: ReactNode;
}): ReactElement {
  return (
    <OpenRow onOpen={onOpen}>
      <TableCell className="w-full max-w-0">
        <div className="flex min-w-0 items-center gap-2">
          {lead ? (
            // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: 只拦截冒泡，操作由其中的控件承担
            <span className="mr-1 inline-flex" onClick={(event) => event.stopPropagation()}>
              {lead}
            </span>
          ) : null}
          <RowTitle description={description} title={<RowOpener>{title}</RowOpener>} />
          {mark}
        </div>
      </TableCell>
      {children}
    </OpenRow>
  );
}
