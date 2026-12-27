import { periodText } from "@pa/kernel/protocol";
import type { AdminCatalogSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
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
  Section,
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
    <ListScrollBody>
      <div className="flex flex-col gap-7">
        <header className="flex flex-col gap-1.5 px-1">
          <h2 className="text-figure @max-md/admin:text-lg text-primary font-medium tabular-nums text-balance">
            {headline}
          </h2>
          <div className="flex items-center gap-2 text-secondary text-caption tabular-nums">
            <span>
              <TimeText value={info.published_at} /> 发布
            </span>
            {info.health && (
              <Magpie.Popover
                aria-label="当前发布详情"
                align="start"
                trigger={
                  <Magpie.Button size="sm" variant="ghost">
                    发布详情 <ChevronDownIcon />
                  </Magpie.Button>
                }
              >
                <MetaList
                  items={[
                    { label: "指标", value: info.health.metrics },
                    { label: "视图", value: info.health.views },
                    { label: "回归断言", value: info.health.assertions },
                  ]}
                />
              </Magpie.Popover>
            )}
          </div>
        </header>

        {disabled > 0 ? (
          <Alert variant="warning">
            <AlertTitle>{disabled} 个指标已停用</AlertTitle>
            <AlertDescription>
              定义与当前数据不匹配。用到它们的视图暂时打不开，重新定义后恢复。
            </AlertDescription>
          </Alert>
        ) : null}

        <Section
          title="数据源"
          action={
            protections.length > 0 ? (
              <Magpie.Button size="sm" variant="ghost" onClick={() => setRulesOpen(true)}>
                保护规则
              </Magpie.Button>
            ) : null
          }
        >
          <SourceTable sources={rows} />
        </Section>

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
  );
}

function SourceTable({ sources }: { sources: readonly GovernanceSourceRow[] }): ReactElement {
  return (
    <Magpie.Table
      aria-label="数据源"
      empty="当前发布没有数据源"
      head={
        <>
          <Magpie.TableHead least="7rem">名称</Magpie.TableHead>
          <Magpie.TableHead secondary width="6rem">
            粒度
          </Magpie.TableHead>
          <Magpie.TableHead numeric width="8.25rem">
            数据截至
          </Magpie.TableHead>
        </>
      }
    >
      {sources.map(({ source, watermark }) => (
        <Magpie.TableRow key={source.id}>
          <Magpie.TableCell>
            <div className="in-[[data-narrow]]:pointer-fine:py-2">
              <span className="block whitespace-normal wrap-anywhere">{source.title}</span>
              <span className="hidden text-secondary text-micro font-normal in-[[data-narrow]]:block">
                {TIME_GRAIN_LABELS[source.time_grain]}
              </span>
            </div>
          </Magpie.TableCell>
          <Magpie.TableCell secondary>{TIME_GRAIN_LABELS[source.time_grain]}</Magpie.TableCell>
          <Magpie.TableCell numeric>
            {watermark ? (
              <span className="whitespace-normal text-pretty">{periodText(watermark)}</span>
            ) : (
              <span title="无可见的截止时间">—</span>
            )}
          </Magpie.TableCell>
        </Magpie.TableRow>
      ))}
    </Magpie.Table>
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
