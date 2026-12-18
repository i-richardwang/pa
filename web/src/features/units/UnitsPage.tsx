import type { ParamDef, WorkspaceSource } from "@pa/kernel/protocol";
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
  filterArtifacts,
  filterCertified,
  filterOfficialViews,
  filterSources,
  groupByDomain,
  pinSummary,
  UNITS_TABS,
  type UnitsTab,
} from "./units_model";

export type UnitsNavigation = {
  runUnit: (unitId: string) => void;
  runView: (viewId: string) => void;
  composeMetrics: (unitIds: string[]) => void;
  forkUnit: (unitId: string) => void;
  openArtifact: (artifactId: string) => void;
};

const TIME_GRAIN_LABELS: Record<string, string> = {
  day: "按日",
  week: "按周",
  month: "按月",
  quarter: "按季",
  year: "按年",
};

/** 指标字典: certified atomic metrics, official preset views, saved views and governed data sources. */
export function UnitsPage({
  tab,
  onTabChange,
  navigation,
}: {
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
          {tab === "certified" ? (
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

function formatParamDefault(param: ParamDef, sources: readonly WorkspaceSource[]): string {
  const value = param.default;
  if (value === undefined) return "必填";
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    if (value.length === 0) return "整体";
    if (param.type === "dimensions") {
      return value.map((v) => resolveDimensionTitle(String(v), sources)).join(" × ");
    }
    return value.join("、");
  }
  return String(value);
}

function formatParamSummary(param: ParamDef, sources: readonly WorkspaceSource[]): string {
  return param.default !== undefined
    ? `${param.title}：${formatParamDefault(param, sources)}`
    : param.title;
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
                    <h3 className="truncate font-medium text-primary text-sm">{view.title}</h3>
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
  const views = useQuery(officialViewsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const context = useQuery(studioContextQueryOptions);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [techExpandedId, setTechExpandedId] = useState<string | null>(null);
  const [domainFilter, setDomainFilter] = useState("全部");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const sources = workspace.data?.sources ?? [];
  const unitTitleById = useMemo(
    () => new Map((units.data ?? []).map((u) => [u.id, u.title])),
    [units.data],
  );
  const viewsByUnitId = useMemo(() => {
    const map = new Map<string, Array<{ id: string; title: string }>>();
    for (const view of views.data ?? []) {
      for (const ref of view.metrics) {
        const list = map.get(ref.unit_id);
        const item = { id: view.id, title: view.title };
        if (list) {
          if (!list.some((existing) => existing.id === view.id)) list.push(item);
        } else {
          map.set(ref.unit_id, [item]);
        }
      }
    }
    return map;
  }, [views.data]);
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
                          <span className="font-book text-primary">{unit.title}</span>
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
                    {expanded ? (
                      <TableRow>
                        <TableCell className="bg-trans-5 whitespace-normal" colSpan={6}>
                          <div className="flex flex-col gap-3 py-1 text-2xs">
                            <div className="grid gap-3 sm:grid-cols-3">
                              <div className="flex flex-col gap-1.5">
                                <span className="font-book text-primary">口径依赖与关联视图</span>
                                {unit.sources.length > 0 ? (
                                  <p className="text-secondary">
                                    数据来源：
                                    {unit.sources
                                      .map((source) => resolveSourceTitle(source, sources))
                                      .join("、")}
                                  </p>
                                ) : null}
                                {unit.calls.length > 0 ? (
                                  <p className="text-secondary">
                                    引用官方指标：
                                    {unit.calls
                                      .map(
                                        (call) => unitTitleById.get(call.unit_id) ?? call.unit_id,
                                      )
                                      .join("、")}
                                  </p>
                                ) : null}
                                {(viewsByUnitId.get(unit.id)?.length ?? 0) > 0 ? (
                                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                    <span className="text-secondary">已收录于官方视图：</span>
                                    {viewsByUnitId.get(unit.id)?.map((view) => (
                                      <button
                                        className="cursor-pointer rounded-full border border-trans-10 bg-surface-primary px-2 py-0.5 text-2xs text-primary hover:bg-trans-5 pa-focus"
                                        key={view.id}
                                        onClick={() => navigation.runView(view.id)}
                                        type="button"
                                      >
                                        {view.title}
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                              <div className="flex flex-col gap-1">
                                <span className="font-book text-primary">可调维度与参数</span>
                                {unit.params.length === 0 ? (
                                  <span className="text-secondary">无需参数</span>
                                ) : (
                                  <ul className="flex flex-col gap-1 text-secondary">
                                    {unit.params.map((param) => (
                                      <li key={param.name}>
                                        <span className="text-primary">{param.title}</span>（默认{" "}
                                        {formatParamDefault(param, sources)}）
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                              <div className="flex flex-col gap-1">
                                <span className="font-book text-primary">质量校验保障</span>
                                <p className="text-secondary leading-5">
                                  {unit.assertion_count > 0
                                    ? `已绑定 ${unit.assertion_count} 条回归断言，数据发布与口径升级时自动核验。`
                                    : "暂无回归断言。"}
                                </p>
                              </div>
                            </div>
                            <div className="border-trans-10 border-t pt-2">
                              <button
                                aria-expanded={techExpandedId === unit.id}
                                className="inline-flex cursor-pointer items-center gap-1 text-2xs text-tertiary hover:text-primary pa-focus"
                                onClick={() =>
                                  setTechExpandedId(techExpandedId === unit.id ? null : unit.id)
                                }
                                type="button"
                              >
                                <span>技术计算步骤（专家）</span>
                                <ChevronDownIcon
                                  aria-hidden="true"
                                  className={`size-3 transition-transform ${
                                    techExpandedId === unit.id ? "rotate-180" : ""
                                  }`}
                                />
                              </button>
                              {techExpandedId === unit.id ? (
                                <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-secondary">
                                  {unit.node_ids.map((node) => (
                                    <li key={node.id}>
                                      <span className="font-mono">{node.id}</span>（
                                      {node.label ?? node.op}）
                                    </li>
                                  ))}
                                </ol>
                              ) : null}
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </TableBody>
      </Table>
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
  return (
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
                  {artifactHasDrift(artifact) ? <Badge variant="warning">可升级</Badge> : null}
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
                  {artifact.owner === "self" ? (
                    <MenuItem
                      disabled={archive.isPending}
                      onClick={() =>
                        archive.mutate(artifact.id, {
                          onSuccess: () =>
                            toastManager.add({
                              type: "success",
                              title: `已归档视图「${artifact.title}」`,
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
                  <span className="font-book text-primary">{source.title}</span>
                  <span className="font-mono text-2xs text-tertiary">{source.id}</span>
                </div>
              </TableCell>
              <TableCell>
                <Badge variant={source.privacy_tier === "strict_anonymous" ? "warning" : "neutral"}>
                  {source.privacy_tier === "strict_anonymous" ? "强匿名调研域" : "业务分析域"}
                </Badge>
              </TableCell>
              <TableCell className="text-secondary">
                {TIME_GRAIN_LABELS[source.time_grain] ?? source.time_grain}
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
