import { periodText } from "@pa/kernel/protocol";
import type { AdminCatalogSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { governanceQueryOptions } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  CopyButton,
  EmptyPanel,
  Explained,
  ListScrollBody,
  Magpie,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
} from "#/ui/index";
import {
  groupReleases,
  protectionRule,
  type ReleaseGroup,
  watermarkSpan,
} from "./governance_format";
import { PanelProgress } from "./PanelProgress";

type GovernanceSourceRow = {
  source: AdminCatalogSource;
  watermark: string | null;
};

/** What data the console currently answers from, how each source is protected, and past releases. */
export function GovernancePanel(): ReactElement {
  const governance = useQuery(governanceQueryOptions);
  const info = governance.data;

  const rows = useMemo<GovernanceSourceRow[]>(() => {
    if (!info) return [];
    return (info.catalog_sources ?? []).map((source) => ({
      source,
      watermark: info.watermarks[source.id] ?? null,
    }));
  }, [info]);

  if (governance.error || !info) {
    return (
      <ListScrollBody>
        {governance.error ? (
          <LoadFailure error={governance.error} retry={() => void governance.refetch()} />
        ) : (
          <PanelProgress />
        )}
      </ListScrollBody>
    );
  }

  const reach = watermarkSpan(info.watermarks);
  const releases = groupReleases(info.history_vintages, info.publication_version);
  const disabled = info.health?.quarantined ?? 0;
  const headline = reach
    ? `${reach.uneven ? "各数据源截至" : "数据截至"} ${reach.text}`
    : rows.length > 0
      ? `当前发布包含 ${rows.length} 个数据源`
      : "尚无可用数据";

  return (
    <ListScrollBody>
      <div className="flex flex-col gap-7">
        <header className="flex flex-col gap-1.5 px-1">
          <h2 className="text-figure text-primary font-medium tabular-nums text-balance">
            {headline}
          </h2>
          <p className="text-secondary text-caption tabular-nums">
            <TimeText value={info.published_at} /> 发布
            {info.health ? (
              <span>
                {` · ${info.health.metrics} 个指标 · ${info.health.views} 个视图 · ${info.health.assertions} 条回归断言`}
              </span>
            ) : null}
          </p>
        </header>

        {disabled > 0 ? (
          <Alert variant="warning">
            <AlertTitle>{disabled} 个指标已停用</AlertTitle>
            <AlertDescription>
              定义与当前数据不匹配。用到它们的视图暂时打不开，重新定义后恢复。
            </AlertDescription>
          </Alert>
        ) : null}

        <Section title="数据源">
          {rows.length === 0 ? (
            <EmptyPanel text="当前发布没有数据源" />
          ) : (
            <SourceTable sources={rows} />
          )}
        </Section>

        {releases.length > 0 ? (
          <Section title="历史发布">
            <ReleaseList releases={releases} />
          </Section>
        ) : null}
      </div>
    </ListScrollBody>
  );
}

function SourceTable({ sources }: { sources: readonly GovernanceSourceRow[] }): ReactElement {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[28%]">名称</TableHead>
          <TableHead className="w-[14%] @max-xl/admin:hidden">数据粒度</TableHead>
          <TableHead className="w-[16%]">数据截至</TableHead>
          <TableHead className="@max-xl/admin:hidden">额外保护</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sources.map(({ source, watermark }) => {
          const rule = protectionRule(source);
          return (
            <TableRow key={source.id}>
              <TableCell className="whitespace-normal font-book text-primary wrap-anywhere">
                {source.title}
                {rule ? (
                  <span className="block font-normal text-secondary text-xs @xl/admin:hidden">
                    <ProtectionRule source={source} />
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-secondary @max-xl/admin:hidden">
                {TIME_GRAIN_LABELS[source.time_grain]}
              </TableCell>
              <TableCell className="text-secondary tabular-nums">
                {watermark ? periodText(watermark) : "—"}
              </TableCell>
              <TableCell className="whitespace-normal text-secondary @max-xl/admin:hidden">
                <ProtectionRule source={source} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function ProtectionRule({ source }: { source: AdminCatalogSource }): ReactElement | null {
  const rule = protectionRule(source);
  if (!rule) return null;
  const slices = (source.safe_slice_dimensions ?? []).map(
    (name) => source.columns.find((column) => column.name === name)?.title ?? name,
  );
  if (slices.length === 0) return <>{rule}</>;
  return <Explained reason={`只能按${slices.join("、")}拆分`}>{rule}</Explained>;
}

function ReleaseList({ releases }: { releases: readonly ReleaseGroup[] }): ReactElement {
  return (
    <Magpie.RowList ordered>
      {releases.map(({ period, vintages, current }) => (
        <Magpie.Row
          key={period}
          inline
          control={
            <CopyButton
              label={`复制${period ?? "其他发布"}的版本标识`}
              hint={vintages.length > 1 ? `复制全部 ${vintages.length} 个版本标识` : "复制版本标识"}
              iconOnly
              value={vintages.join("\n")}
            />
          }
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-primary">{period ?? "其他发布"}</span>
            {current ? <Badge>当前使用</Badge> : null}
            <span className="ml-auto text-secondary text-caption tabular-nums">
              {vintages.length} 次发布
            </span>
          </div>
        </Magpie.Row>
      ))}
    </Magpie.RowList>
  );
}
