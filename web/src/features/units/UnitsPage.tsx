import {
  MetricDetails,
  PersonalTab,
  SourceDetails,
  TermList,
  ArtifactEditor,
} from "./AssetDetails";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ChevronDownIcon,
  GitForkIcon,
  LayersIcon,
  LayoutGridIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import { Fragment, type ReactElement, useCallback, useMemo, useState } from "react";
import { resolveDimensionTitle, resolveSourceTitle } from "#/features/studio/dimension_catalog";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  studioContextQueryOptions,
  useAssetMutation,
  useArchiveArtifactMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  EmptyPanel,
  ListControlBar,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  MenuItem,
  RowMenu,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextTab,
  TextTabs,
  TextTabsList,
  toastManager,
  useDetachedTabs,
  useSetTitlebarTabs,
} from "#/ui/index";
import {
  artifactHasDrift,
  artifactMetricSummary,
  artifactModeBadge,
  formatParamSummary,
  filterArtifacts,
  filterCertified,
  filterOfficialViews,
  filterSources,
  groupByDomain,
  pinSummary,
  UNITS_TABS,
  type UnitsTab,
} from "./units_model";

import type { UnitsNavigation } from "./units_model";
export function UnitsPage({
  term,
  tab,
  onTabChange,
  navigation,
}: {
  term?: string;
  tab: UnitsTab;
  onTabChange: (tab: UnitsTab) => void;
  navigation: UnitsNavigation;
}): ReactElement {
  const [keyword, setKeyword] = useState("");
  const { tabProps, panelProps } = useDetachedTabs(tab);
  const revealTab = useCallback((node: HTMLButtonElement | null) => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  useSetTitlebarTabs(
    useMemo(
      () => (
        <TextTabs
          onValueChange={(next) => {
            const entry = UNITS_TABS.find((item) => item.value === next);
            if (entry) onTabChange(entry.value);
          }}
          value={tab}
        >
          <TextTabsList aria-label="指标字典" placement="titlebar">
            {UNITS_TABS.map((entry) => (
              <TextTab
                key={entry.value}
                ref={entry.value === tab ? revealTab : undefined}
                value={entry.value}
                {...tabProps(entry.value)}
              >
                {entry.label}
              </TextTab>
            ))}
          </TextTabsList>
        </TextTabs>
      ),
      [onTabChange, revealTab, tab, tabProps],
    ),
  );

  return (
    <ListPageBody>
      <ListControlBar
        right={
          <ListControlSearch
            aria-label="搜索指标字典"
            onValueChange={setKeyword}
            placeholder="搜索名称、业务域或说明"
            value={keyword}
          />
        }
      />
      <ListScrollBody>
        <div className="outline-none" {...panelProps}>
          {tab === "terms" ? (
            <TermList term={term} keyword={keyword} />
          ) : tab === "personal" ? (
            <PersonalTab keyword={keyword} navigation={navigation} />
          ) : tab === "certified" ? (
            <CertifiedTab keyword={keyword} navigation={navigation} />
          ) : tab === "views" ? (
            <OfficialViewsTab keyword={keyword} navigation={navigation} />
          ) : tab === "artifacts" ? (
            <ArtifactsTab keyword={keyword} navigation={navigation} />
          ) : (
            <SourcesTab keyword={keyword} />
          )}
        </div>
      </ListScrollBody>
    </ListPageBody>
  );
}

function QueryState({ error, pending }: { error: unknown; pending: boolean }): ReactElement | null {
  const message = errorText(error);
  if (message) {
    return (
      <Alert variant="error">
        <AlertTitle>{message}</AlertTitle>
      </Alert>
    );
  }
  return pending ? <LoadingMark className="py-16" /> : null;
}

function DomainPills({
  domains,
  active,
  onSelect,
}: {
  domains: readonly string[];
  active: string;
  onSelect: (domain: string) => void;
}): ReactElement | null {
  if (domains.length <= 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-3">
      {domains.map((domain) => (
        <button
          aria-pressed={active === domain}
          className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-2xs transition-colors pa-focus ${
            active === domain
              ? "border-trans-20 bg-surface-secondary font-book text-primary"
              : "border-trans-10 text-secondary hover:bg-trans-5"
          }`}
          key={domain}
          onClick={() => onSelect(domain)}
          type="button"
        >
          {domain}
        </button>
      ))}
    </div>
  );
}

function OfficialViewsTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement {
  const [detail, setDetail] = useState<string>();
  const views = useQuery(officialViewsQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const [domainFilter, setDomainFilter] = useState("全部");

  const unitTitleById = useMemo(
    () => new Map((units.data ?? []).map((u) => [u.id, u.title])),
    [units.data],
  );
  const sources = workspace.data?.sources ?? [];
  const filtered = useMemo(
    () => filterOfficialViews(views.data ?? [], keyword),
    [views.data, keyword],
  );
  const domains = useMemo(
    () => ["全部", ...groupByDomain(views.data ?? []).map((g) => g.domain)],
    [views.data],
  );
  const rows = useMemo(
    () =>
      domainFilter === "全部"
        ? filtered
        : filtered.filter((v) => (v.domain?.trim() || "其他") === domainFilter),
    [filtered, domainFilter],
  );

  if (!views.data) return <QueryState error={views.error} pending={views.isPending} />;
  if (rows.length === 0) {
    return (
      <>
        <DomainPills active={domainFilter} domains={domains} onSelect={setDomainFilter} />
        <EmptyPanel text={keyword ? "没有匹配的官方视图" : "暂无官方预设视图"} />
      </>
    );
  }

  return (
    <div>
      <DomainPills active={domainFilter} domains={domains} onSelect={setDomainFilter} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((view) => {
          const groupLabel =
            view.group_by === undefined
              ? undefined
              : view.group_by.length === 0
                ? "整体"
                : view.group_by.map((col) => resolveDimensionTitle(col, sources)).join(" × ");
          return (
            <article
              className="flex flex-col justify-between gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4"
              key={view.id}
            >
              <div className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <LayoutGridIcon aria-hidden="true" className="size-4 shrink-0 text-secondary" />
                    <button
                      type="button"
                      className="truncate font-medium text-primary text-sm hover:underline"
                      onClick={() => setDetail(view.id)}
                    >
                      {view.title}
                    </button>
                  </div>
                  {view.domain ? <Badge className="shrink-0">{view.domain}</Badge> : null}
                </div>
                {view.description ? (
                  <p className="line-clamp-3 text-2xs text-secondary leading-5">
                    {view.description}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {view.metrics.map((ref) => (
                    <Badge key={`${ref.unit_id}:${ref.as ?? ""}`}>
                      {unitTitleById.get(ref.unit_id) ?? ref.unit_id}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 border-trans-10 border-t pt-2.5">
                <span className="truncate text-2xs text-tertiary">
                  {groupLabel ? `默认按 ${groupLabel}` : `${view.metrics.length} 项官方指标`}
                </span>
                <Button onClick={() => navigation.runView(view.id)} size="xs" variant="secondary">
                  <PlayIcon aria-hidden="true" />
                  打开视图
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      {(() => {
        const activeView = detail ? rows.find((v) => v.id === detail) : undefined;
        return activeView?.metrics[0] ? (
          <MetricDetails
            view={activeView}
            id={activeView.metrics[0].unit_id}
            close={() => setDetail(undefined)}
            navigation={navigation}
          />
        ) : null;
      })()}
    </div>
  );
}

function CertifiedTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const context = useQuery(studioContextQueryOptions);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [domainFilter, setDomainFilter] = useState("全部");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const sources = workspace.data?.sources ?? [];
  const domains = useMemo(
    () => ["全部", ...groupByDomain(units.data ?? []).map((g) => g.domain)],
    [units.data],
  );
  const filtered = useMemo(() => filterCertified(units.data ?? [], keyword), [units.data, keyword]);
  const groups = useMemo(() => {
    const all = groupByDomain(filtered);
    return domainFilter === "全部" ? all : all.filter((g) => g.domain === domainFilter);
  }, [filtered, domainFilter]);

  function toggleSelected(id: string): void {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.filter((item) => item !== id)
        : prev.length < 12
          ? [...prev, id]
          : prev,
    );
  }

  if (!units.data) return <QueryState error={units.error} pending={units.isPending} />;
  if (groups.length === 0) {
    return (
      <>
        <DomainPills active={domainFilter} domains={domains} onSelect={setDomainFilter} />
        <EmptyPanel text={keyword ? "没有匹配的官方指标" : "暂无官方指标"} />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DomainPills active={domainFilter} domains={domains} onSelect={setDomainFilter} />
        {selectedIds.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pb-3">
            <span className="text-2xs text-secondary tabular-nums">
              已选 {selectedIds.length} 项指标
            </span>
            <Button onClick={() => setSelectedIds([])} size="xs" variant="tertiary">
              <XIcon aria-hidden="true" />
              清空
            </Button>
            <Button
              onClick={() =>
                selectedIds.length === 1
                  ? navigation.runUnit(selectedIds[0]!)
                  : navigation.composeMetrics(selectedIds)
              }
              size="xs"
              variant="primary"
            >
              <LayersIcon aria-hidden="true" />
              {selectedIds.length === 1 ? "查看指标" : `组合查看（${selectedIds.length}）`}
            </Button>
          </div>
        ) : null}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-9" />
            <TableHead>官方指标</TableHead>
            <TableHead>数据来源</TableHead>
            <TableHead>默认维度与参数</TableHead>
            <TableHead className="text-right">校验保障</TableHead>
            <TableHead className="w-48" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((group) => (
            <Fragment key={group.domain}>
              {groups.length > 1 || domainFilter === "全部" ? (
                <TableRow className="bg-surface-secondary">
                  <TableCell className="py-1.5 font-book text-2xs text-secondary" colSpan={6}>
                    {group.domain}（{group.items.length}）
                  </TableCell>
                </TableRow>
              ) : null}
              {group.items.map((unit) => {
                const expanded = expandedId === unit.id;
                const checked = selectedIds.includes(unit.id);
                return (
                  <Fragment key={unit.id}>
                    <TableRow>
                      <TableCell className="w-9 pr-0">
                        <Checkbox
                          aria-label={`勾选组合 ${unit.title}`}
                          checked={checked}
                          onCheckedChange={() => toggleSelected(unit.id)}
                        />
                      </TableCell>
                      <TableCell className="max-w-96 whitespace-normal">
                        <div className="flex flex-col gap-0.5">
                          <button
                            type="button"
                            className="text-left font-book text-primary hover:underline"
                            onClick={() => setExpandedId(unit.id)}
                          >
                            {unit.title}
                          </button>
                          <span className="font-mono text-2xs text-tertiary">
                            {unit.id}@{unit.version}
                          </span>
                          {unit.description ? (
                            <span className="line-clamp-2 text-2xs text-secondary leading-5">
                              {unit.description}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-56 whitespace-normal">
                        <div className="flex flex-wrap gap-1">
                          {unit.sources.map((source) => (
                            <Badge key={source}>{resolveSourceTitle(source, sources)}</Badge>
                          ))}
                          {unit.sources.length === 0 && unit.calls.length > 0 ? (
                            <Badge>复合指标（引用 {unit.calls.length} 项）</Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-64 whitespace-normal">
                        {unit.params.length === 0 ? (
                          <span className="text-2xs text-secondary">—</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {unit.params.map((param) => (
                              <Badge key={param.name}>{formatParamSummary(param, sources)}</Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {unit.assertion_count > 0 ? (
                          <Badge variant="success">{unit.assertion_count} 条已校验</Badge>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            aria-expanded={expanded}
                            onClick={() => setExpandedId(expanded ? null : unit.id)}
                            size="xs"
                            variant="tertiary"
                          >
                            详情
                            <ChevronDownIcon
                              aria-hidden="true"
                              className={`size-3 transition-transform ${expanded ? "rotate-180" : ""}`}
                            />
                          </Button>
                          <Button
                            onClick={() => navigation.runUnit(unit.id)}
                            size="xs"
                            variant="secondary"
                          >
                            <PlayIcon aria-hidden="true" />
                            运行
                          </Button>
                          {context.data?.agent_enabled ? (
                            <Button
                              onClick={() => navigation.forkUnit(unit.id)}
                              size="xs"
                              variant="tertiary"
                            >
                              <GitForkIcon aria-hidden="true" />
                              派生
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </TableBody>
      </Table>
      {expandedId ? (
        <MetricDetails id={expandedId} close={() => setExpandedId(null)} navigation={navigation} />
      ) : null}
    </div>
  );
}

function ArtifactsTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement {
  const artifacts = useQuery(artifactsQueryOptions);
  const edit = useAssetMutation();
  const [selected, setSelected] = useState<{ id: string; drift: boolean }>();
  const archive = useArchiveArtifactMutation();
  const rows = useMemo(
    () => filterArtifacts(artifacts.data ?? [], keyword),
    [artifacts.data, keyword],
  );
  if (!artifacts.data) return <QueryState error={artifacts.error} pending={artifacts.isPending} />;
  if (rows.length === 0) {
    return (
      <EmptyPanel
        description="在探索页运行分析后，点击「存为视图」即可保存。"
        text={keyword ? "没有匹配的已存视图" : "还没有已存视图"}
      />
    );
  }
  const activeArtifact = selected ? rows.find((a) => a.id === selected.id) : undefined;
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>视图</TableHead>
            <TableHead>包含指标</TableHead>
            <TableHead>更新方式</TableHead>
            <TableHead>可见性</TableHead>
            <TableHead className="w-12" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((artifact) => {
            const mode = artifactModeBadge(artifact);
            return (
              <TableRow key={artifact.id}>
                <TableCell className="max-w-80 whitespace-normal">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      className="h-auto px-0 py-0 text-left"
                      onClick={() => navigation.openArtifact(artifact.id)}
                      size="xs"
                      variant="tertiary"
                    >
                      {artifact.title}
                    </Button>
                    {artifactHasDrift(artifact) ? (
                      <button
                        type="button"
                        onClick={() => setSelected({ id: artifact.id, drift: true })}
                      >
                        <Badge variant="warning">可升级</Badge>
                      </button>
                    ) : null}
                    {artifact.owner === "shared" ? <Badge>他人共享</Badge> : null}
                  </div>
                </TableCell>
                <TableCell className="max-w-72 truncate text-secondary text-xs">
                  {artifactMetricSummary(artifact)}
                </TableCell>
                <TableCell>
                  <span title={pinSummary(artifact)}>
                    <Badge variant={mode.tone}>{mode.label}</Badge>
                  </span>
                </TableCell>
                <TableCell className="text-secondary">
                  {artifact.visibility === "shared" ? "团队共享" : "仅自己"}
                </TableCell>
                <TableCell className="p-2 text-right">
                  <RowMenu label={`视图操作：${artifact.title}`}>
                    <MenuItem onClick={() => navigation.openArtifact(artifact.id)}>
                      <PlayIcon aria-hidden="true" />
                      在探索中打开
                    </MenuItem>
                    {artifact.owner === "self" && (
                      <MenuItem onClick={() => setSelected({ id: artifact.id, drift: false })}>
                        编辑视图
                      </MenuItem>
                    )}
                    {artifact.owner === "self" ? (
                      <MenuItem
                        disabled={archive.isPending}
                        onClick={() =>
                          archive.mutate(artifact.id, {
                            onSuccess: () =>
                              toastManager.add({
                                type: "success",
                                title: `已归档视图「${artifact.title}」`,
                                actionProps: {
                                  children: "撤销",
                                  onClick: () =>
                                    edit.mutate(
                                      { id: artifact.id, patch: { restore: true } },
                                      {
                                        onError: (e) =>
                                          toastManager.add({
                                            type: "error",
                                            title: errorText(e) ?? "恢复失败",
                                          }),
                                      },
                                    ),
                                },
                              }),
                            onError: (error) =>
                              toastManager.add({
                                type: "error",
                                title: errorText(error) ?? "归档视图失败",
                              }),
                          })
                        }
                      >
                        <ArchiveIcon aria-hidden="true" />
                        归档视图
                      </MenuItem>
                    ) : null}
                  </RowMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {selected && activeArtifact ? (
        <ArtifactEditor
          artifact={activeArtifact}
          drift={selected.drift}
          close={() => setSelected(undefined)}
        />
      ) : null}
    </>
  );
}

function SourcesTab({ keyword }: { keyword: string }): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const rows = useMemo(
    () => filterSources(workspace.data?.sources ?? [], keyword),
    [workspace.data, keyword],
  );
  if (!workspace.data) return <QueryState error={workspace.error} pending={workspace.isPending} />;
  if (rows.length === 0)
    return <EmptyPanel text={keyword ? "没有匹配的数据源" : "暂无可见数据源"} />;
  const latestMark = workspace.data.sources
    .map((s) => s.watermark)
    .filter((w): w is string => Boolean(w))
    .sort()
    .at(-1);
  return (
    <div className="flex flex-col gap-2">
      <p
        className="text-2xs text-secondary"
        title={`发布标识：${workspace.data.publication_version}`}
      >
        {latestMark ? `最新数据截至 ${latestMark}` : "已连接当前发布"}
        ；受限字段按你的权限自动隐藏。
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>数据源</TableHead>
            <TableHead>治理层级</TableHead>
            <TableHead>时间粒度</TableHead>
            <TableHead>数据水位</TableHead>
            <TableHead>可用字段</TableHead>
            <TableHead>受限字段</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((source) => (
            <TableRow key={source.id}>
              <TableCell className="max-w-72 whitespace-normal">
                <div className="flex flex-col gap-0.5">
                  <SourceDetails source={source} />
                  <span className="font-mono text-2xs text-tertiary">{source.id}</span>
                </div>
              </TableCell>
              <TableCell>
                <Badge variant={source.privacy_tier === "strict_anonymous" ? "warning" : "neutral"}>
                  {source.privacy_tier === "strict_anonymous" ? "强匿名调研域" : "业务分析域"}
                </Badge>
              </TableCell>
              <TableCell className="text-secondary">
                {TIME_GRAIN_LABELS[source.time_grain] ?? "未声明"}
              </TableCell>
              <TableCell className="font-mono text-secondary tabular-nums">
                {source.watermark ?? "—"}
              </TableCell>
              <TableCell className="max-w-96 whitespace-normal text-2xs text-secondary leading-5">
                {source.columns.map((column) => column.title).join("、")}
              </TableCell>
              <TableCell className="tabular-nums">
                {source.withheld_columns.length > 0 ? (
                  <Badge variant="warning">{source.withheld_columns.length}</Badge>
                ) : (
                  "—"
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
