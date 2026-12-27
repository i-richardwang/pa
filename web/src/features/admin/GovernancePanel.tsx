import { periodText } from "@pa/kernel/protocol";
import type { AdminCatalogSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { FileClockIcon, ShieldCheckIcon } from "lucide-react";
import { type ReactElement, useMemo, useRef, useState } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { governanceQueryOptions } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  CopyButton,
  MetaList,
  ListScrollBody,
  Magpie,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Section,
  ListControlBar,
  ListToolGroup,
  ListTable,
  TableHeader,
  TableRow,
  TableCell,
  TableBody,
  TableHead,
  EmptyPanel,
  TimeText,
} from "#/ui/index";
import {
  groupReleases,
  groupProtections,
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
  const releaseTools = useRef<HTMLFieldSetElement>(null);
  const [rulesOpen, setRulesOpen] = useState(false);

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

  const protections = groupProtections(info.catalog_sources ?? []);
  const reach = watermarkSpan(info.watermarks);
  const releases = groupReleases(info.history_vintages, info.publication_version);
  const disabled = info.health?.quarantined ?? 0;
  const partial = rows.some(({ watermark }) => !watermark);
  const headline = reach ? (
    <>
      <span className="inline-block">
        {partial ? "可见数据截至" : reach.uneven ? "各数据源截至" : "数据截至"}
      </span>{" "}
      <span className="inline-block max-w-full">{reach.text}</span>
    </>
  ) : rows.length > 0 ? (
    `当前发布包含 ${rows.length} 个数据源`
  ) : (
    "尚无可用数据"
  );

  return (
    <section aria-label="数据源" className="flex min-h-0 flex-1 flex-col">
      <ListControlBar
        left={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums @max-2xl/admin:contents">
            <h2 className="text-body font-medium text-balance tabular-nums @max-2xl/admin:basis-full">
              {headline}
            </h2>
            <span className="whitespace-nowrap text-secondary text-caption tabular-nums">
              <TimeText value={info.published_at} /> 发布
            </span>
          </div>
        }
        right={
          (info.health || protections.length > 0) && (
            <ListToolGroup ref={releaseTools} label="发布与保护">
              {info.health && (
                <span className="inline-flex">
                  <Popover>
                    <PopoverTrigger
                      render={<Magpie.Button size="sm" variant="ghost" icon={<FileClockIcon />} />}
                    >
                      发布详情
                    </PopoverTrigger>
                    <PopoverPopup
                      aria-label="当前发布详情"
                      anchor={releaseTools}
                      align="end"
                      sideOffset={8}
                      className="w-(--anchor-width) min-w-40 max-w-(--available-width) rounded-xl px-4 py-3"
                    >
                      <MetaList
                        className="grid-cols-[1fr_auto] tabular-nums [&_dd]:text-right [&_dd]:font-medium"
                        items={[
                          { label: "指标", value: info.health.metrics },
                          { label: "视图", value: info.health.views },
                          { label: "回归断言", value: info.health.assertions },
                        ]}
                      />
                    </PopoverPopup>
                  </Popover>
                </span>
              )}
              {protections.length > 0 && (
                <Magpie.Button
                  size="sm"
                  variant="ghost"
                  icon={<ShieldCheckIcon />}
                  onClick={() => setRulesOpen(true)}
                >
                  保护规则
                </Magpie.Button>
              )}
            </ListToolGroup>
          )
        }
      />
      <ListScrollBody>
        <div className="flex flex-col gap-7">
          {disabled > 0 ? (
            <Alert variant="warning">
              <AlertTitle>{disabled} 个指标已停用</AlertTitle>
              <AlertDescription>
                定义与当前数据不匹配。用到它们的视图暂时打不开，重新定义后恢复。
              </AlertDescription>
            </Alert>
          ) : null}

          <SourceTable sources={rows} />
          {protections.length > 0 && (
            <Magpie.Sheet title="数据源保护规则" open={rulesOpen} onOpenChange={setRulesOpen}>
              <Magpie.SheetBody>
                <div className="flex flex-col gap-5">
                  {protections.map(({ rule, slices, sources }) => (
                    <div
                      key={sources[0]!.id}
                      className="flex flex-col gap-3 border-hairline not-first:border-t not-first:pt-5"
                    >
                      <ul className="font-medium text-primary text-sm">
                        {sources.map((source) => (
                          <li key={source.id}>{source.title}</li>
                        ))}
                      </ul>
                      <MetaList
                        items={[
                          { label: "隐私保护", value: rule },
                          { label: "可拆分维度", value: slices.length ? slices.join("、") : null },
                        ]}
                      />
                    </div>
                  ))}
                </div>
              </Magpie.SheetBody>
            </Magpie.Sheet>
          )}
          {releases.length > 0 ? (
            <Section title="历史发布">
              <ReleaseList releases={releases} />
            </Section>
          ) : null}
        </div>
      </ListScrollBody>
    </section>
  );
}

function SourceTable({ sources }: { sources: readonly GovernanceSourceRow[] }): ReactElement {
  if (!sources.length) return <EmptyPanel text="当前发布没有数据源" />;
  return (
    <ListTable aria-label="数据源" className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead>数据源</TableHead>
          <TableHead className="w-1/4 @max-md/admin:hidden">数据粒度</TableHead>
          <TableHead className="w-32 text-right @lg/admin:w-44">数据截至</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sources.map(({ source, watermark }) => (
          <TableRow key={source.id}>
            <TableCell className="whitespace-normal wrap-anywhere">
              <span className="font-book text-sm">{source.title}</span>
              <span className="block text-secondary text-xs @md/admin:hidden">
                {TIME_GRAIN_LABELS[source.time_grain]}
              </span>
            </TableCell>
            <TableCell className="text-secondary @max-md/admin:hidden">
              {TIME_GRAIN_LABELS[source.time_grain]}
            </TableCell>
            <TableCell className="text-right text-secondary tabular-nums whitespace-normal text-pretty">
              {watermark ? periodText(watermark) : <span title="无可见的截止时间">—</span>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </ListTable>
  );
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
