import { periodText } from "@pa/kernel/protocol";
import { DefinitionView, RecipeDiffView } from "@pa/result-view";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { GitForkIcon, PlayIcon, SparklesIcon, StampIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import {
  certifiedUnitsQueryOptions,
  inspectMetricQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { formatParamDefault } from "#/shared/catalog";
import { Badge, Button, Magpie, MenuItem, MetaList, SheetSection } from "#/ui/index";
import { assetLink, InlineLink, PageBody, type PageProps } from "./asset_page";
import { CertificationRecordDialog } from "./CertificationRecordDialog";
import { MetricTicket } from "./MetricTicket";
import { QueryState } from "./QueryState";
import { type AssetPage, metricKey } from "./units_model";

const NO_SOURCES: readonly WorkspaceSource[] = [];

/** The sources the numbers come from, each a page of its own, and how recent they are. */
function DataSources({
  ids,
  sources,
  open,
}: {
  ids: readonly string[];
  sources: readonly WorkspaceSource[];
  open: (page: AssetPage) => void;
}): ReactElement | null {
  if (ids.length === 0) return null;
  return (
    <>
      {ids.map((id) => {
        const source = sources.find((item) => item.id === id);
        if (!source)
          return (
            <p className="text-xs text-secondary" key={id}>
              来源信息不可用，截止时间未知
            </p>
          );
        return (
          <div
            key={id}
            className="flex flex-wrap items-baseline justify-between gap-x-3 text-caption leading-5"
          >
            <InlineLink onClick={() => open({ kind: "source", id, title: source.title })}>
              {source.title}
            </InlineLink>
            <span className="text-secondary tabular-nums">
              {[
                TIME_GRAIN_LABELS[source.time_grain],
                source.watermark ? `截至${periodText(source.watermark)}` : "截止时间未知",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        );
      })}
    </>
  );
}

/** One metric in full, from what it means to what is built on it. */
export function MetricPage({
  inlineTitle,
  id,
  version,
  open,
  navigation,
  ask,
}: PageProps): ReactElement {
  const query = useQuery(inspectMetricQueryOptions(id, version));
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const certified = useQuery({ ...certifiedUnitsQueryOptions, enabled: version !== undefined });
  const own = useQuery({
    ...personalMetricsQueryOptions,
    enabled: version !== undefined && query.data?.metric.space === "personal",
  });
  const [showReading, setShowReading] = useState(!inlineTitle);
  const [showGroups, setShowGroups] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const workspace = useQuery(workspaceQueryOptions);
  const d = query.error ? undefined : query.data;
  const sources = workspace.data?.sources ?? NO_SOURCES;
  const metric = d?.metric;
  const newest = [...(certified.data ?? []), ...(own.data ?? [])].find((unit) => unit.id === id);
  const superseded = metric && newest && newest.version !== metric.version;
  useRegisterPageContext(
    metric && {
      label: `指标「${metric.title}」${superseded ? `历史版本 v${metric.version}` : ""}`,
      unit_id: id,
      unit_version: version,
    },
  );
  if (!d || !metric)
    return (
      <PageBody>
        {inlineTitle && <h2>{inlineTitle}</h2>}
        <QueryState query={query} />
      </PageBody>
    );

  const openMetric = (ref: { id: string; version?: string; title?: string }) =>
    open({
      kind: "metric",
      id: ref.id,
      version: ref.version,
      title: ref.title ?? d.calls.find((call) => call.unit_id === ref.id)?.title ?? "引用指标",
    });
  const sourceList = d.sources.length ? (
    workspace.error || workspace.isPending ? (
      <QueryState query={workspace} />
    ) : (
      <DataSources ids={d.sources} open={open} sources={sources} />
    )
  ) : null;
  const parent = d.derived_from;
  const groups = d.dimensions.filter((item) => item.groupable).map((item) => item.title);
  const metricLink = (ref: { id: string; version?: string; title: string }) => (
    <span key={metricKey(ref.id, ref.version)}>
      <InlineLink onClick={() => openMetric(ref)}>{ref.title}</InlineLink>
      {ref.version && <span className="ml-1.5 text-secondary">v{ref.version}</span>}
    </span>
  );
  const relationships = [
    {
      label: "上游指标",
      items: d.calls.map(({ unit_id, version, title }) =>
        metricLink({ id: unit_id, version, title }),
      ),
    },
    { label: "下游指标", items: d.downstream.map(metricLink) },
    {
      label: "官方视图",
      items: d.official_views.map(({ id, title }) => (
        <InlineLink key={id} onClick={() => open({ kind: "view", id, title })}>
          {title}
        </InlineLink>
      )),
    },
    {
      label: "看板",
      items: d.boards.map(({ id, title }) => (
        <InlineLink key={id} onClick={() => navigation.openBoard(id)}>
          {title}
        </InlineLink>
      )),
    },
  ].filter(({ items }) => items.length);
  const showRecord = admin && metric.status === "certified";

  return (
    <PageBody
      actions={
        <>
          {ask ? (
            <Magpie.Button icon={<SparklesIcon />} onClick={ask} variant="ghost">
              向 AI 提问
            </Magpie.Button>
          ) : null}
          <Magpie.Button
            icon={<PlayIcon />}
            onClick={() => navigation.runUnit(id)}
            variant="primary"
          >
            {superseded ? "查看最新版数据" : "查看数据"}
          </Magpie.Button>
        </>
      }
      link={assetLink("/units", {
        metric: id,
        version: metric.version,
        tab: metric.space === "personal" ? "personal" : undefined,
      })}
      menu={
        (ask || showRecord) && (
          <>
            {ask ? (
              <MenuItem onClick={() => navigation.forkUnit(id, version)} icon={<GitForkIcon />}>
                派生新指标
              </MenuItem>
            ) : null}
            {showRecord ? (
              <MenuItem onClick={() => setRecordOpen(true)} icon={<StampIcon />}>
                查看认证记录
              </MenuItem>
            ) : null}
          </>
        )
      }
    >
      {inlineTitle && <MetricTicket inspection={d} sources={sourceList} />}
      {(!inlineTitle && metric.description) || parent || superseded ? (
        <SheetSection>
          {!inlineTitle && metric.description ? (
            <p className="text-pretty text-primary text-body">{metric.description}</p>
          ) : null}
          {parent ? (
            <p className="text-secondary text-xs">
              基于「<InlineLink onClick={() => openMetric(parent)}>{parent.title}</InlineLink>」派生
            </p>
          ) : null}
          {superseded ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge>历史版本 v{metric.version}</Badge>
            </div>
          ) : null}
        </SheetSection>
      ) : null}
      {d.diff && d.diff.equivalence !== "identical" ? (
        <SheetSection title="与原指标的差异">
          <RecipeDiffView diff={d.diff} onOpenMetric={openMetric} reading={d.reading} />
        </SheetSection>
      ) : null}
      <SheetSection
        title="计算方式"
        action={
          inlineTitle ? (
            <Button
              size="xs"
              variant="tertiary-subtle"
              aria-expanded={showReading}
              onClick={() => setShowReading((value) => !value)}
            >
              {showReading ? "收起口径说明" : "展开口径说明"}
            </Button>
          ) : metric.domain ? (
            <span className="text-caption text-ink-2">{metric.domain}</span>
          ) : undefined
        }
      >
        {d.fixed_dimensions?.length ? (
          <p className="text-secondary text-sm">
            按{d.fixed_dimensions.map((item) => item.title).join(" × ")}分别计算
          </p>
        ) : null}
        {showReading && (
          <DefinitionView
            copyText={copyText}
            diff={d.diff}
            onOpenMetric={openMetric}
            reading={d.reading}
            recipe={d.recipe}
            sql={d.sql}
            title={metric.title}
          />
        )}
        {groups.length ? (
          <div className="space-y-1">
            <Button
              size="xs"
              variant="tertiary-subtle"
              className="-ml-2"
              aria-expanded={showGroups}
              onClick={() => setShowGroups((value) => !value)}
            >
              {showGroups ? "收起可选分组" : `查看可选分组（${groups.length}）`}
            </Button>
            {showGroups ? <p className="text-caption leading-5">{groups.join("、")}</p> : null}
          </div>
        ) : (
          <p className="text-caption text-secondary">当前不可添加分组</p>
        )}
      </SheetSection>
      {metric.params.length > 0 ? (
        <SheetSection title="计算参数">
          <MetaList
            items={metric.params.map((param) => ({
              label: param.title,
              value: formatParamDefault(param),
            }))}
          />
        </SheetSection>
      ) : null}
      {!inlineTitle && sourceList ? (
        <SheetSection title="数据与时间">{sourceList}</SheetSection>
      ) : null}
      {relationships.length > 0 && (
        <SheetSection title="上下游">
          <MetaList
            items={relationships.map(({ label, items }) => ({
              label,
              value: <span className="flex flex-col items-start gap-1.5">{items}</span>,
            }))}
          />
        </SheetSection>
      )}
      {recordOpen ? (
        <CertificationRecordDialog
          close={() => setRecordOpen(false)}
          id={id}
          params={metric.params}
          reading={d.reading}
          title={metric.title}
          version={metric.version}
        />
      ) : null}
    </PageBody>
  );
}
