import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo } from "react";
import { certifiedUnitsQueryOptions, personalMetricsQueryOptions } from "#/queries";
import { filterMetrics, groupByDomain } from "#/shared/catalog";
import { ALL_DOMAINS, useDomainPicker } from "#/shared/domain_picker";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Button,
  Checkbox,
  Magpie,
  SearchInput,
  ScrollArea,
  Sheet,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "#/ui/index";
import type { ExploreTarget } from "./explore_model";

/** Metrics one card may combine. */
const MAX_METRICS = 12;

/** What the reader is in the middle of; the page keeps it while the catalog is closed. */
export interface CatalogState {
  /** Metrics ticked to be read together. */
  selected: readonly string[];
  keyword: string;
  domain: string;
}
export const CATALOG_START: CatalogState = {
  selected: [],
  keyword: "",
  domain: ALL_DOMAINS,
};

interface CatalogProps {
  state: CatalogState;
  onState: (state: CatalogState) => void;
  onOpen: (target: ExploreTarget) => void;
}

function Entry({
  title,
  description,
  control,
  onOpen,
}: {
  title: string;
  description?: string;
  control?: ReactNode;
  onOpen: () => void;
}): ReactElement {
  return (
    <Magpie.Row control={control} inline>
      <div className="flex min-w-0 items-center gap-3">
        <div className="min-w-0 flex-1">
          <Magpie.RowButton onClick={onOpen} title={description}>
            <span className="font-medium">{title}</span>
          </Magpie.RowButton>
          {description && description !== title ? (
            <p className="mt-0.5 line-clamp-2 text-caption text-ink-2 pointer-coarse:line-clamp-none">
              {description}
            </p>
          ) : null}
        </div>
      </div>
    </Magpie.Row>
  );
}

function EntryList({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="rounded-xl" data-frame="rows">
      <Magpie.RowList>{children}</Magpie.RowList>
    </div>
  );
}

/** One tab's entries once its query has answered, or why there are none. */
function Entries({
  pending,
  empty,
  children,
}: {
  pending: boolean;
  empty: string | null;
  children: ReactNode;
}): ReactElement | null {
  if (pending)
    return (
      <div className="flex justify-center py-10">
        <Magpie.Spinner aria-label="正在读取目录" size="lg" />
      </div>
    );
  if (empty === "") return null;
  if (empty)
    return (
      <p className="px-3 py-10 text-center text-caption text-ink-2" role="status">
        {empty}
      </p>
    );
  return <>{children}</>;
}

function Catalog({ state, onState, onOpen }: CatalogProps): ReactElement {
  const { selected, keyword, domain } = state;
  const certified = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);

  const units = useMemo(
    () => [
      ...(personal.data ?? []).map((metric) => ({ ...metric, domain: "我的指标" })),
      ...(certified.data ?? []),
    ],
    [personal.data, certified.data],
  );
  const domains = useMemo(() => groupByDomain(units).map((group) => group.domain), [units]);
  const picker = useDomainPicker(domains, domain, (next) => onState({ ...state, domain: next }));
  const shownDomain = picker.narrowing.value;
  const groups = groupByDomain(filterMetrics(units, keyword)).filter(
    (group) => shownDomain === ALL_DOMAINS || group.domain === shownDomain,
  );
  const titleOf = (id: string) => units.find((unit) => unit.id === id)?.title ?? id;
  const sources = [certified, personal];
  const failure = sources.find((source) => source.isError);
  const absent = (count: number, none: string) =>
    count > 0 ? null : failure ? "" : keyword.trim() ? "没有匹配的结果" : none;

  const toggle = (id: string) =>
    onState({
      ...state,
      selected: selected.includes(id)
        ? selected.filter((item) => item !== id)
        : selected.length < MAX_METRICS
          ? [...selected, id]
          : selected,
    });

  return (
    <section aria-label="指标目录" className="@container/catalog flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 px-4 pb-3 @md/catalog:px-6">
        <div className="flex min-h-9 items-center gap-1" data-slot="catalog-tools">
          <SearchInput
            className="flex-1"
            aria-label="搜索指标"
            onValueChange={(keyword) => onState({ ...state, keyword })}
            placeholder="搜索指标"
            value={keyword}
          />
          {picker.control}
        </div>
        {picker.chip}
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        key={JSON.stringify([keyword, shownDomain])}
        scrollFade
      >
        <div className="px-4 pb-4 @md/catalog:px-6">
          {failure ? (
            <div className="mb-3">
              <LoadFailure
                error={failure.error}
                retry={() => {
                  for (const source of sources) if (source.isError) void source.refetch();
                }}
              />
            </div>
          ) : null}
          <Entries
            empty={absent(groups.length, "还没有指标")}
            pending={certified.isPending || personal.isPending}
          >
            {groups.map((group) => (
              <section aria-label={group.domain} className="not-first:mt-5" key={group.domain}>
                {shownDomain === ALL_DOMAINS && (
                  <h3 className="px-1 pb-1.5 font-medium text-caption text-ink-2">
                    {group.domain}
                  </h3>
                )}
                <EntryList>
                  {group.items.map(({ id, title, description }) => (
                    <Entry
                      description={description}
                      key={id}
                      control={
                        <Checkbox
                          aria-label={`勾选组合指标 ${title}`}
                          checked={selected.includes(id)}
                          disabled={selected.length >= MAX_METRICS && !selected.includes(id)}
                          onCheckedChange={() => toggle(id)}
                        />
                      }
                      onOpen={() => (selected.length ? toggle(id) : onOpen({ kind: "unit", id }))}
                      title={title}
                    />
                  ))}
                </EntryList>
              </section>
            ))}
          </Entries>
        </div>
      </ScrollArea>

      {selected.length > 0 ? (
        <section
          aria-label="多指标组合栏"
          className="flex shrink-0 flex-col gap-2 border-hairline border-t px-4 py-3 @md/catalog:px-6"
        >
          <ul className="flex max-h-[min(7rem,18dvh)] flex-wrap gap-1.5 overflow-y-auto overscroll-contain [@media(max-height:32rem)]:flex-nowrap [@media(max-height:32rem)]:overflow-x-auto [@media(max-height:32rem)]:[&>li]:shrink-0">
            {selected.map((id) => (
              <li
                className="flex min-h-7 min-w-0 items-center rounded-full bg-muted pointer-coarse:min-h-9 pr-0.5 pl-2 text-micro"
                key={id}
              >
                <span className="max-w-40 truncate" title={titleOf(id)}>
                  {titleOf(id)}
                </span>
                <Button
                  aria-label={`移除 ${titleOf(id)}`}
                  className="text-secondary"
                  onClick={() => toggle(id)}
                  size="icon-xs"
                  variant="tertiary"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {selected.length === MAX_METRICS ? (
              <span className="mr-auto text-micro text-ink-2" role="status">
                已达上限
              </span>
            ) : null}
            <Button onClick={() => onState({ ...state, selected: [] })} variant="tertiary">
              清空
            </Button>
            <Button
              onClick={() =>
                onOpen(
                  selected.length === 1
                    ? { kind: "unit", id: selected[0]! }
                    : { kind: "metrics", ids: [...selected] },
                )
              }
              variant="primary"
            >
              {selected.length === 1 ? "查看指标" : `组合查看（${selected.length} 项）`}
            </Button>
          </div>
        </section>
      ) : null}
    </section>
  );
}

/** The catalog beside whatever is on screen; opening something from it closes it. */
export function MetricPicker({
  open,
  onOpenChange,
  onOpen,
  ...catalog
}: CatalogProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetPopup className="max-w-md">
        <SheetHeader className="px-4 pb-3">
          <SheetTitle>选择指标分析</SheetTitle>
        </SheetHeader>
        <Catalog
          {...catalog}
          onOpen={(target) => {
            onOpenChange(false);
            onOpen(target);
          }}
        />
      </SheetPopup>
    </Sheet>
  );
}
