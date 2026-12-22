import type { ArtifactView, WorkspaceUnit } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  BookmarkIcon,
  LayersIcon,
  LayoutGridIcon,
  PlayIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  personalMetricsQueryOptions,
  officialViewsQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  EmptyPanel,
  Input,
  ScrollArea,
} from "#/ui/index";
import { artifactHasDrift, artifactMetricSummary, artifactModeBadge } from "../units/units_model";
import { filterOfficialViews, groupUnitsByDomain } from "./studio_model";

function filterUnits(units: readonly WorkspaceUnit[], keyword: string) {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...units];
  return units.filter((unit) =>
    `${unit.title} ${unit.id} ${unit.domain ?? ""} ${unit.description ?? ""}`
      .toLowerCase()
      .includes(needle),
  );
}

function filterSavedArtifacts(artifacts: readonly ArtifactView[], keyword: string) {
  const needle = keyword.trim().toLowerCase();
  return artifacts.filter(
    (artifact) =>
      !artifact.archived &&
      (!needle ||
        `${artifact.title} ${artifact.description ?? ""} ${artifact.logic_pin.unit_id}`
          .toLowerCase()
          .includes(needle)),
  );
}

type CatalogTab = "views" | "metrics" | "saved";

/**
 * Studio exploration catalog: one-click official preset views, domain-grouped atomic metrics
 * with multi-select View composition, and saved personal/shared views.
 */
export function QuickLauncher({
  onRun,
  onRunView,
  onComposeMetrics,
  onRunArtifact,
  runningId,
}: {
  onRun: (unitId: string) => void;
  onRunView: (viewId: string) => void;
  onComposeMetrics: (unitIds: string[]) => void;
  onRunArtifact: (artifactId: string) => void;
  /** The entry being opened; choosing any other one takes its place. */
  runningId: string | null;
}): ReactElement {
  const officialViews = useQuery(officialViewsQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);
  const all = useMemo(
    () => [
      ...(personal.data ?? []).map((m) => ({ ...m, domain: "我的指标" })),
      ...(certified.data ?? []),
    ],
    [personal.data, certified.data],
  );
  const units = {
    data: all,
    isPending: certified.isPending || personal.isPending,
    error: personal.error ?? certified.error,
  };
  const artifacts = useQuery(artifactsQueryOptions);
  const [tab, setTab] = useState<CatalogTab>("views");
  const [keyword, setKeyword] = useState("");
  const [domainFilter, setDomainFilter] = useState<string>("全部");
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([]);

  const visibleViews = useMemo(
    () => filterOfficialViews(officialViews.data ?? [], keyword),
    [officialViews.data, keyword],
  );
  const visibleUnits = useMemo(() => filterUnits(units.data ?? [], keyword), [units.data, keyword]);
  const domains = useMemo(
    () => ["全部", ...groupUnitsByDomain(units.data ?? []).map((g) => g.domain)],
    [units.data],
  );
  const groupedUnits = useMemo(() => {
    const groups = groupUnitsByDomain(visibleUnits);
    return domainFilter === "全部" ? groups : groups.filter((g) => g.domain === domainFilter);
  }, [visibleUnits, domainFilter]);
  const activeArtifacts = useMemo(
    () => (artifacts.data ?? []).filter((artifact) => !artifact.archived),
    [artifacts.data],
  );
  const visibleArtifacts = useMemo(
    () => filterSavedArtifacts(activeArtifacts, keyword),
    [activeArtifacts, keyword],
  );
  const unitTitleById = useMemo(
    () => new Map((units.data ?? []).map((u) => [u.id, u.title])),
    [units.data],
  );

  const error =
    errorText(officialViews.error) ?? errorText(units.error) ?? errorText(artifacts.error);

  function toggleMetric(id: string): void {
    setSelectedMetrics((prev) =>
      prev.includes(id)
        ? prev.filter((item) => item !== id)
        : prev.length < 12
          ? [...prev, id]
          : prev,
    );
  }

  function handleCompose(): void {
    if (selectedMetrics.length === 0) return;
    if (selectedMetrics.length === 1) {
      onRun(selectedMetrics[0]!);
    } else {
      onComposeMetrics(selectedMetrics);
    }
  }

  return (
    <section aria-label="指标与视图目录" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-trans-10 border-b px-3 py-2.5">
        <Input
          aria-label="搜索视图或指标"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索官方视图、指标或已存视图"
          size="sm"
          type="search"
          value={keyword}
        />
        <div
          aria-label="目录分类"
          className="grid grid-cols-3 gap-1 rounded-lg bg-surface-secondary p-0.5 text-2xs"
          role="tablist"
        >
          {(
            [
              { id: "views", label: "官方视图", count: officialViews.data?.length },
              { id: "metrics", label: "指标", count: units.data?.length },
              { id: "saved", label: "已存视图", count: activeArtifacts.length },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                aria-selected={active}
                className={`cursor-pointer rounded-md px-2 py-1 text-center transition-colors pa-focus ${
                  active
                    ? "bg-surface-primary font-book text-primary"
                    : "text-secondary hover:text-primary"
                }`}
                key={item.id}
                onClick={() => setTab(item.id)}
                role="tab"
                type="button"
              >
                {item.label}
                {item.count !== undefined ? (
                  <span className="ml-1 text-tertiary tabular-nums">{item.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-2.5 p-2">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}

          {tab === "views" ? (
            <>
              {officialViews.isPending ? <LoadingMark className="py-10" /> : null}
              {officialViews.data && visibleViews.length === 0 ? (
                <EmptyPanel text={keyword ? "没有匹配的官方视图" : "暂无官方预设视图"} />
              ) : null}
              {visibleViews.map((view) => (
                <button
                  className="group flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-trans-10 px-2.5 py-2 text-left transition-colors hover:bg-trans-5 disabled:opacity-60 pa-focus"
                  disabled={runningId === view.id}
                  key={view.id}
                  onClick={() => onRunView(view.id)}
                  type="button"
                >
                  <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                    <LayoutGridIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-secondary"
                    />
                    <span className="min-w-0 flex-1 truncate">{view.title}</span>
                    {runningId === view.id ? (
                      <LoadingMark className="size-3" />
                    ) : (
                      <PlayIcon
                        aria-hidden="true"
                        className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                      />
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-1 pl-5">
                    {view.domain ? <Badge>{view.domain}</Badge> : null}
                    <Badge>{view.metrics.length} 项指标</Badge>
                  </span>
                  {view.description ? (
                    <span className="line-clamp-2 pl-5 text-2xs text-secondary leading-5">
                      {view.description}
                    </span>
                  ) : null}
                </button>
              ))}
            </>
          ) : tab === "metrics" ? (
            <>
              {units.isPending ? <LoadingMark className="py-10" /> : null}
              {domains.length > 2 ? (
                <div className="flex flex-wrap gap-1 px-1">
                  {domains.map((domain) => (
                    <button
                      aria-pressed={domainFilter === domain}
                      className={`cursor-pointer rounded-full border px-2 py-0.5 text-2xs pa-focus ${
                        domainFilter === domain
                          ? "border-trans-20 bg-surface-secondary font-book text-primary"
                          : "border-trans-10 text-secondary hover:bg-trans-5"
                      }`}
                      key={domain}
                      onClick={() => setDomainFilter(domain)}
                      type="button"
                    >
                      {domain}
                    </button>
                  ))}
                </div>
              ) : null}
              {units.data && groupedUnits.length === 0 ? (
                <EmptyPanel text="没有匹配的指标" />
              ) : null}
              {groupedUnits.map((group) => (
                <div className="flex flex-col gap-0.5" key={group.domain}>
                  <h2 className="px-2 pt-1.5 pb-0.5 font-book text-2xs text-tertiary">
                    {group.domain}
                  </h2>
                  {group.units.map((unit) => {
                    const checked = selectedMetrics.includes(unit.id);
                    return (
                      <div
                        className={`group flex items-start gap-1.5 rounded-md px-2 py-1.5 transition-colors ${
                          checked ? "bg-surface-secondary" : "hover:bg-trans-5"
                        }`}
                        key={unit.id}
                      >
                        <div className="pt-0.5">
                          <Checkbox
                            aria-label={`勾选组合指标 ${unit.title}`}
                            checked={checked}
                            onCheckedChange={() => toggleMetric(unit.id)}
                          />
                        </div>
                        <button
                          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left disabled:opacity-60 pa-focus"
                          disabled={runningId === unit.id}
                          onClick={() => onRun(unit.id)}
                          type="button"
                        >
                          <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                            <span className="min-w-0 flex-1 truncate">{unit.title}</span>
                            {runningId === unit.id ? (
                              <LoadingMark className="size-3" />
                            ) : (
                              <PlayIcon
                                aria-hidden="true"
                                className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                              />
                            )}
                          </span>
                          {unit.description ? (
                            <span className="line-clamp-1 text-2xs text-secondary leading-4">
                              {unit.description}
                            </span>
                          ) : null}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </>
          ) : (
            <>
              {artifacts.isPending ? <LoadingMark className="py-10" /> : null}
              {artifacts.data && visibleArtifacts.length === 0 ? (
                <EmptyPanel
                  description="打开任意指标或组合视图后，点击卡片上的「存为视图」即可保存。"
                  text={keyword ? "没有匹配的已存视图" : "还没有已存视图"}
                />
              ) : null}
              {visibleArtifacts.map((artifact) => {
                const mode = artifactModeBadge(artifact);
                return (
                  <button
                    className="group flex w-full cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:opacity-60 pa-focus"
                    disabled={runningId === artifact.id}
                    key={artifact.id}
                    onClick={() => onRunArtifact(artifact.id)}
                    type="button"
                  >
                    <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                      <BookmarkIcon aria-hidden="true" className="size-3 shrink-0 text-secondary" />
                      <span className="min-w-0 flex-1 truncate">{artifact.title}</span>
                      {runningId === artifact.id ? (
                        <LoadingMark className="size-3" />
                      ) : (
                        <PlayIcon
                          aria-hidden="true"
                          className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      )}
                    </span>
                    <span className="flex flex-wrap items-center gap-1 pl-4 text-2xs text-secondary">
                      <Badge variant={mode.tone}>{mode.label}</Badge>
                      <Badge>{artifact.visibility === "shared" ? "共享" : "私有"}</Badge>
                      {artifactHasDrift(artifact) ? <Badge variant="warning">可升级</Badge> : null}
                      <span className="truncate">{artifactMetricSummary(artifact)}</span>
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </ScrollArea>

      {selectedMetrics.length > 0 ? (
        <section
          aria-label="多指标组合栏"
          className="flex flex-col gap-2 border-trans-10 border-t bg-surface-secondary px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            {selectedMetrics.map((id) => (
              <Badge className="gap-1 pr-1" key={id}>
                <span className="max-w-28 truncate">{unitTitleById.get(id) ?? id}</span>
                <button
                  aria-label={`移除 ${unitTitleById.get(id) ?? id}`}
                  className="cursor-pointer text-secondary hover:text-primary pa-focus"
                  onClick={() => toggleMetric(id)}
                  type="button"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              </Badge>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <Button onClick={() => setSelectedMetrics([])} size="xs" variant="tertiary">
              清空
            </Button>
            <Button
              disabled={runningId === "compose"}
              onClick={handleCompose}
              size="xs"
              variant="primary"
            >
              <LayersIcon aria-hidden="true" />
              {selectedMetrics.length === 1
                ? "查看指标"
                : `组合查看（${selectedMetrics.length} 项）`}
            </Button>
          </div>
        </section>
      ) : (
        <footer className="flex items-center justify-between border-trans-10 border-t px-3 py-2 text-2xs text-secondary tabular-nums">
          <span>
            {officialViews.data?.length ?? 0} 个视图 · {units.data?.length ?? 0} 项指标
          </span>
          <span className="inline-flex items-center gap-1 text-tertiary">
            <SparklesIcon aria-hidden="true" className="size-3" />
            勾选多指标自由组合
          </span>
        </footer>
      )}
    </section>
  );
}
