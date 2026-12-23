import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
} from "#/queries";
import { filterMetrics, filterOfficialViews, groupByDomain } from "#/shared/catalog";
import {
  artifactHasDrift,
  artifactMetricSummary,
  artifactModeBadge,
  filterArtifacts,
} from "#/shared/saved_view";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Input,
  ListControlCategory,
  RowTitle,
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
}
export const CATALOG_START: CatalogState = { tab: "views", selected: [] };

interface CatalogProps {
  state: CatalogState;
  onState: (state: CatalogState) => void;
  onOpen: (target: StudioTarget) => void;
}

function Entry({
  title,
  description,
  trailing,
  leading,
  onOpen,
}: {
  title: string;
  description?: string;
  trailing?: ReactNode;
  leading?: ReactNode;
  onOpen: () => void;
}): ReactElement {
  return (
    <li className="flex items-center rounded-lg hover:bg-trans-5">
      {leading}
      <button
        className={cn(
          "pa-focus flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg py-2 pr-2.5 text-left",
          leading ? "pl-2.5" : "pl-3",
        )}
        onClick={onOpen}
        type="button"
      >
        <RowTitle className="flex-1" description={description} title={title} />
        {trailing}
      </button>
    </li>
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
}): ReactElement {
  if (pending) return <LoadingMark className="py-10" />;
  if (empty) return <p className="px-3 py-10 text-center text-secondary text-xs">{empty}</p>;
  return <>{children}</>;
}

/** Everything a card can be opened from: official views, metrics to combine, and saved views. */
export function Catalog({ state, onState, onOpen }: CatalogProps): ReactElement {
  const { tab, selected } = state;
  const officialViews = useQuery(officialViewsQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);
  const artifacts = useQuery(artifactsQueryOptions);
  const [keyword, setKeyword] = useState("");
  const [domain, setDomain] = useState(ALL_DOMAINS);

  const units = useMemo(
    () => [
      ...(personal.data ?? []).map((metric) => ({ ...metric, domain: "我的指标" })),
      ...(certified.data ?? []),
    ],
    [personal.data, certified.data],
  );
  const domains = useMemo(() => groupByDomain(units).map((group) => group.domain), [units]);
  const views = filterOfficialViews(officialViews.data ?? [], keyword);
  const groups = groupByDomain(filterMetrics(units, keyword)).filter(
    (group) => domain === ALL_DOMAINS || group.domain === domain,
  );
  const saved = filterArtifacts(artifacts.data ?? [], keyword);
  const titleOf = (id: string) => units.find((unit) => unit.id === id)?.title ?? id;
  const error = [officialViews, certified, personal, artifacts].map((q) => errorText(q.error));
  const failure = error.find(Boolean);
  const absent = (count: number, none: string) =>
    count > 0 || failure ? null : keyword.trim() ? "没有匹配的结果" : none;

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
    <section aria-label="指标目录" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-1 px-6 pb-1">
        <Input
          aria-label="搜索视图或指标"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索"
          type="search"
          value={keyword}
        />
        <div className="flex items-center justify-between gap-2">
          <TextTabs
            onValueChange={(next: CatalogState["tab"]) => onState({ ...state, tab: next })}
            value={tab}
          >
            <TextTabsList aria-label="目录分类" className="h-10 px-0 text-sm md:h-10 md:text-xs">
              {TABS.map(({ id, label }) => (
                <TextTab key={id} value={id}>
                  {label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
          {tab === "metrics" && domains.length > 1 ? (
            <div className="-mr-2.5">
              <ListControlCategory
                aria-label="业务域"
                onValueChange={setDomain}
                options={[ALL_DOMAINS, ...domains].map((value) => ({ value, label: value }))}
                value={domain}
              />
            </div>
          ) : null}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="px-3 pb-4">
          {failure ? (
            <Alert className="mx-3" variant="error">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          ) : null}
          {tab === "views" ? (
            <Entries
              empty={absent(views.length, "还没有官方视图")}
              pending={officialViews.isPending}
            >
              <ul>
                {views.map(({ id, title, description }) => (
                  <Entry
                    description={description}
                    key={id}
                    onOpen={() => onOpen({ kind: "view", id })}
                    title={title}
                  />
                ))}
              </ul>
            </Entries>
          ) : tab === "metrics" ? (
            <Entries
              empty={absent(groups.length, "还没有指标")}
              pending={certified.isPending || personal.isPending}
            >
              {groups.map((group) => (
                <section aria-label={group.domain} className="not-first:mt-4" key={group.domain}>
                  <h3 className="px-3 pt-1 pb-1 text-2xs text-tertiary">{group.domain}</h3>
                  <ul>
                    {group.items.map(({ id, title, description }) => (
                      <Entry
                        description={description}
                        key={id}
                        leading={
                          <Checkbox
                            aria-label={`勾选组合指标 ${title}`}
                            checked={selected.includes(id)}
                            className="ml-3"
                            onCheckedChange={() => toggle(id)}
                          />
                        }
                        onOpen={() => onOpen({ kind: "unit", id })}
                        title={title}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </Entries>
          ) : (
            <Entries
              empty={absent(saved.length, "还没有存过视图。打开一张卡片，选「存为视图」")}
              pending={artifacts.isPending}
            >
              <ul>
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
              </ul>
            </Entries>
          )}
        </div>
      </ScrollArea>

      {selected.length > 0 ? (
        <section
          aria-label="多指标组合栏"
          className="flex flex-col gap-3 border-trans-10 border-t px-6 py-4"
        >
          <ul className="flex flex-wrap gap-1.5">
            {selected.map((id) => (
              <li
                className="flex h-7 min-w-0 items-center rounded-lg bg-trans-5 pr-0.5 pl-2 text-2xs"
                key={id}
              >
                <span className="max-w-40 truncate">{titleOf(id)}</span>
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
          <div className="flex items-center justify-end gap-2">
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
