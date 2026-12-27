import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo } from "react";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
} from "#/queries";
import { filterMetrics, filterOfficialViews, groupByDomain } from "#/shared/catalog";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  artifactHasDrift,
  artifactMetricSummary,
  artifactModeBadge,
  filterArtifacts,
} from "#/shared/saved_view";
import {
  Badge,
  Button,
  Checkbox,
  ListControlCategory,
  Magpie,
  ScrollArea,
  Sheet,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  TextTab,
  TextTabs,
  TextTabsList,
} from "#/ui/index";
import type { StudioTarget } from "./studio_model";

const TABS = [
  { id: "views", label: "官方视图" },
  { id: "metrics", label: "指标" },
  { id: "saved", label: "已存视图" },
] as const;

/** Metrics one card may combine. */
const MAX_METRICS = 12;
const ALL_DOMAINS = "全部业务域";

/** What the reader is in the middle of; the page keeps it while the catalog is closed. */
export interface CatalogState {
  tab: (typeof TABS)[number]["id"];
  /** Metrics ticked to be read together. */
  selected: readonly string[];
  keyword: string;
  domain: string;
}
export const CATALOG_START: CatalogState = {
  tab: "views",
  selected: [],
  keyword: "",
  domain: ALL_DOMAINS,
};

interface CatalogProps {
  state: CatalogState;
  onState: (state: CatalogState) => void;
  onOpen: (target: StudioTarget) => void;
}

function Entry({
  title,
  description,
  trailing,
  control,
  onOpen,
}: {
  title: string;
  description?: string;
  trailing?: ReactNode;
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
        {trailing}
        {!control ? (
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-2" />
        ) : null}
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

/** Everything a card can be opened from: official views, metrics to combine, and saved views. */
export function Catalog({ state, onState, onOpen }: CatalogProps): ReactElement {
  const { tab, selected, keyword, domain } = state;
  const officialViews = useQuery(officialViewsQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);
  const artifacts = useQuery(artifactsQueryOptions);

  const units = useMemo(
    () => [
      ...(personal.data ?? []).map((metric) => ({ ...metric, domain: "我的指标" })),
      ...(certified.data ?? []),
    ],
    [personal.data, certified.data],
  );
  const domains = useMemo(() => groupByDomain(units).map((group) => group.domain), [units]);
  const views = filterOfficialViews(officialViews.data ?? [], keyword);
  const shownDomain = domains.includes(domain) ? domain : ALL_DOMAINS;
  const groups = groupByDomain(filterMetrics(units, keyword)).filter(
    (group) => shownDomain === ALL_DOMAINS || group.domain === shownDomain,
  );
  const saved = filterArtifacts(artifacts.data ?? [], keyword);
  const titleOf = (id: string) => units.find((unit) => unit.id === id)?.title ?? id;
  const sources =
    tab === "metrics" ? [certified, personal] : tab === "views" ? [officialViews] : [artifacts];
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
        <Magpie.SearchInput
          aria-label="搜索视图或指标"
          onValueChange={(keyword) => onState({ ...state, keyword })}
          placeholder={
            tab === "metrics" ? "搜索指标" : tab === "views" ? "搜索官方视图" : "搜索已存视图"
          }
          value={keyword}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TextTabs
            onValueChange={(next: CatalogState["tab"]) => onState({ ...state, tab: next })}
            value={tab}
          >
            <TextTabsList aria-label="目录分类">
              {TABS.map(({ id, label }) => (
                <TextTab key={id} value={id}>
                  {label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
          {tab === "metrics" && domains.length > 1 ? (
            <div className="min-w-0 max-w-full">
              <ListControlCategory
                aria-label="业务域"
                onValueChange={(domain) => onState({ ...state, domain })}
                options={[ALL_DOMAINS, ...domains].map((value) => ({ value, label: value }))}
                value={shownDomain}
              />
            </div>
          ) : null}
        </div>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        key={JSON.stringify([tab, keyword, shownDomain])}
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
          {tab === "views" ? (
            <Entries
              empty={absent(views.length, "还没有官方视图")}
              pending={officialViews.isPending}
            >
              <EntryList>
                {views.map(({ id, title, description }) => (
                  <Entry
                    description={description}
                    key={id}
                    onOpen={() => onOpen({ kind: "view", id })}
                    title={title}
                  />
                ))}
              </EntryList>
            </Entries>
          ) : tab === "metrics" ? (
            <Entries
              empty={absent(groups.length, "还没有指标")}
              pending={certified.isPending || personal.isPending}
            >
              {groups.map((group) => (
                <section aria-label={group.domain} className="not-first:mt-5" key={group.domain}>
                  <h3 className="px-1 pb-1.5 font-medium text-caption text-ink-2">
                    {group.domain}
                  </h3>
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
                        onOpen={() => onOpen({ kind: "unit", id })}
                        title={title}
                      />
                    ))}
                  </EntryList>
                </section>
              ))}
            </Entries>
          ) : (
            <Entries
              empty={absent(saved.length, "还没有存过视图。打开一张卡片，选「存为视图」")}
              pending={artifacts.isPending}
            >
              <EntryList>
                {saved.map((artifact) => (
                  <Entry
                    description={[
                      ...[artifactMetricSummary(artifact)].filter(
                        (text) => text !== artifact.title,
                      ),
                      artifactModeBadge(artifact).label,
                      ...(artifact.visibility === "shared" ? ["团队共享"] : []),
                    ].join(" · ")}
                    key={artifact.id}
                    onOpen={() => onOpen({ kind: "artifact", id: artifact.id })}
                    title={artifact.title}
                    trailing={
                      artifactHasDrift(artifact) ? <Badge variant="warning">有更新</Badge> : null
                    }
                  />
                ))}
              </EntryList>
            </Entries>
          )}
        </div>
      </ScrollArea>

      {selected.length > 0 ? (
        <section
          aria-label="多指标组合栏"
          className="flex shrink-0 flex-col gap-3 border-hairline border-t p-4 @md/catalog:px-6"
        >
          <ul className="flex max-h-[min(8rem,21dvh)] flex-wrap gap-1.5 overflow-y-auto">
            {selected.map((id) => (
              <li
                className="flex min-h-7 min-w-0 items-center rounded-lg bg-muted pr-0.5 pl-2 text-micro"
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
          <div className="flex flex-wrap items-center justify-end gap-2">
            {selected.length === MAX_METRICS ? (
              <span className="mr-auto text-caption text-ink-2" role="status">
                最多组合 {MAX_METRICS} 项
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
export function CatalogSheet({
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
        <SheetHeader className="pb-3">
          <SheetTitle>指标目录</SheetTitle>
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
