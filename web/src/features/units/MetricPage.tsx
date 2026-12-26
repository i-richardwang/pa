import { periodText } from "@pa/kernel/protocol";
import { DefinitionView, RecipeDiffView } from "@pa/result-view";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { GitForkIcon, PlayIcon, SparklesIcon, StampIcon } from "lucide-react";
import { Fragment, type ReactElement, useMemo, useState } from "react";
import { copyText } from "#/lib/clipboard";
import {
  certifiedUnitsQueryOptions,
  inspectMetricQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { formatParamDefault, resolveSourceTitle } from "#/shared/catalog";
import { Badge, Button, MenuItem, MetaList, SheetSection } from "#/ui/index";
import { CopyIdItem, InlineLink, PageBody, type PageProps } from "./asset_page";
import { CertificationRecordDialog } from "./CertificationRecordDialog";
import { LineageGraph } from "./LineageGraph";
import { metricLineage } from "./lineage_model";
import { QueryState } from "./QueryState";
import type { AssetPage } from "./units_model";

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
  const read = ids.map((id) => {
    const watermark = sources.find((source) => source.id === id)?.watermark;
    return {
      id,
      title: resolveSourceTitle(id, sources),
      through: watermark ? periodText(watermark) : undefined,
    };
  });
  const dates = new Set(read.flatMap(({ through }) => through ?? []));
  return (
    <SheetSection title="数据">
      <MetaList
        items={[
          {
            label: "来源",
            value: (
              <span>
                {read.map(({ id, title }, at) => (
                  <Fragment key={id}>
                    {at > 0 ? "、" : null}
                    <InlineLink onClick={() => open({ kind: "source", id, title })}>
                      {title}
                    </InlineLink>
                  </Fragment>
                ))}
              </span>
            ),
          },
          {
            label: "截至",
            value:
              dates.size <= 1
                ? [...dates][0]
                : read
                    .flatMap(({ title, through }) => (through ? `${title} ${through}` : []))
                    .join("；"),
          },
        ]}
      />
    </SheetSection>
  );
}

/** One metric in full, from what it means to what is built on it. */
export function MetricPage({ id, version, from, open, navigation, ask }: PageProps): ReactElement {
  const views = useQuery({ ...officialViewsQueryOptions, enabled: from?.kind === "view" });
  const view = from?.kind === "view" ? views.data?.find((item) => item.id === from.id) : undefined;
  const viewRef = view?.metrics.find((ref) => ref.unit_id === id);
  const query = useQuery(inspectMetricQueryOptions(id, version));
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const certified = useQuery({ ...certifiedUnitsQueryOptions, enabled: version !== undefined });
  const own = useQuery({
    ...personalMetricsQueryOptions,
    enabled: version !== undefined && query.data?.metric.space === "personal",
  });
  const [recordOpen, setRecordOpen] = useState(false);
  const workspace = useQuery(workspaceQueryOptions);
  const d = query.error ? undefined : query.data;
  const sources = workspace.data?.sources ?? NO_SOURCES;
  const lineage = useMemo(() => d && metricLineage(d, sources), [d, sources]);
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
  if (!d || !metric || !lineage)
    return (
      <PageBody>
        <QueryState query={query} />
      </PageBody>
    );

  const grouping = metric.params.find((param) => param.type === "dimensions");
  const fixed = d.fixed_dimensions ?? [];
  const fixedKeys = new Set(fixed.map((item) => item.key));
  const rawGroupDefault = grouping ? (view?.group_by ?? grouping.default) : undefined;
  const extraDefaults = Array.isArray(rawGroupDefault)
    ? rawGroupDefault.map(String).filter((key) => !fixedKeys.has(key))
    : undefined;
  const defaults = new Set(extraDefaults ?? []);
  const dimensions = grouping
    ? d.dimensions.filter(
        (dimension) =>
          dimension.groupable && !defaults.has(dimension.key) && !fixedKeys.has(dimension.key),
      )
    : [];
  const dimTitle = (key: string) =>
    d.dimensions.find((item) => item.key === key)?.title ??
    fixed.find((item) => item.key === key)?.title ??
    formatParamDefault(grouping!, sources, [key]);
  const openMetric = (ref: { id: string; version: string; title?: string }) =>
    open({
      kind: "metric",
      id: ref.id,
      version: ref.version,
      title: ref.title ?? d.calls.find((call) => call.unit_id === ref.id)?.title ?? ref.id,
    });
  const parent = d.derived_from;
  const dependents = d.downstream.length + d.official_views.length + d.boards.length;

  return (
    <PageBody
      actions={
        <>
          {ask ? (
            <Button onClick={ask} variant="tertiary">
              <SparklesIcon aria-hidden="true" />向 AI 提问
            </Button>
          ) : null}
          <Button onClick={() => navigation.runUnit(id)} variant="primary">
            <PlayIcon aria-hidden="true" />
            {superseded ? "查看最新版数据" : "查看数据"}
          </Button>
        </>
      }
      menu={
        <>
          {ask ? (
            <MenuItem onClick={() => navigation.forkUnit(id, version)}>
              <GitForkIcon aria-hidden="true" />
              派生新指标
            </MenuItem>
          ) : null}
          {admin && metric.status === "certified" ? (
            <MenuItem onClick={() => setRecordOpen(true)}>
              <StampIcon aria-hidden="true" />
              查看认证记录
            </MenuItem>
          ) : null}
          <CopyIdItem id={id} />
        </>
      }
    >
      {metric.description || metric.domain || parent || superseded ? (
        <SheetSection>
          {metric.description ? (
            <p className="text-pretty text-primary text-sm leading-6">{metric.description}</p>
          ) : null}
          {parent ? (
            <p className="text-secondary text-xs">
              基于「<InlineLink onClick={() => openMetric(parent)}>{parent.title}</InlineLink>」派生
            </p>
          ) : null}
          {metric.domain || superseded ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {metric.domain ? <Badge>{metric.domain}</Badge> : null}
              {superseded ? <Badge>历史版本 v{metric.version}</Badge> : null}
            </div>
          ) : null}
        </SheetSection>
      ) : null}
      {d.diff && d.diff.equivalence !== "identical" ? (
        <SheetSection title="与原指标的差异">
          <RecipeDiffView diff={d.diff} onOpenMetric={openMetric} reading={d.reading} />
        </SheetSection>
      ) : null}
      <SheetSection title="计算方式">
        <DefinitionView
          copyText={copyText}
          diff={d.diff}
          onOpenMetric={openMetric}
          reading={d.reading}
          recipe={d.recipe}
          title={metric.title}
        />
      </SheetSection>
      <DataSources ids={d.sources} open={open} sources={sources} />
      {metric.params.length > 0 || fixed.length > 0 ? (
        <SheetSection title="拆分与参数">
          <MetaList
            items={[
              ...(fixed.length > 0
                ? [{ label: "固定拆分", value: fixed.map((item) => item.title).join(" × ") }]
                : []),
              ...metric.params.map((param) =>
                param === grouping
                  ? {
                      label: fixed.length > 0 ? "默认追加拆分" : "默认拆分",
                      value:
                        extraDefaults === undefined
                          ? "必填"
                          : extraDefaults.length === 0
                            ? fixed.length > 0
                              ? "不追加"
                              : "整体"
                            : extraDefaults.map(dimTitle).join(" × "),
                    }
                  : {
                      label: param.title,
                      value: formatParamDefault(param, sources, viewRef?.params?.[param.name]),
                    },
              ),
              { label: "还可以按", value: dimensions.map((item) => item.title).join("、") },
            ]}
          />
        </SheetSection>
      ) : null}
      <SheetSection
        action={
          dependents > 0 ? (
            <span className="text-secondary text-xs tabular-nums">{dependents} 处引用</span>
          ) : null
        }
        title="上下游"
      >
        <LineageGraph
          {...lineage}
          onOpen={(node) => {
            const { target, title } = node;
            if (target.kind === "board") navigation.openBoard(target.id);
            else if (target.kind === "metric") open({ ...target, title });
            else open({ kind: target.kind, id: target.id, title });
          }}
        />
      </SheetSection>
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
