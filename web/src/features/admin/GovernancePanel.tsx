import { periodText } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import type { GrantableSensitivity, WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { CopyIcon } from "lucide-react";
import type { ReactElement } from "react";
import { useCopyToClipboard } from "#/lib/clipboard";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { governanceQueryOptions, workspaceQueryOptions } from "#/queries";
import { ROLE_LABELS } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  EmptyPanel,
  ListScrollBody,
  MenuItem,
  Explained,
  RowMenu,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
  toastManager,
} from "#/ui/index";
import {
  groupReleases,
  protectionRule,
  type ReleaseGroup,
  watermarkSpan,
} from "./governance_format";

/** What data the console currently answers from, how each source is protected, and past releases. */
export function GovernancePanel(): ReactElement {
  const governance = useQuery(governanceQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const failed = [governance, workspace].filter((query) => query.error);
  const info = governance.data;
  const sources = workspace.data?.sources;

  if (failed[0] || !info || !sources) {
    return (
      <ListScrollBody>
        {failed[0] ? (
          <LoadFailure
            error={failed[0].error}
            retry={() => {
              for (const query of failed) void query.refetch();
            }}
          />
        ) : (
          <LoadingMark className="py-16" />
        )}
      </ListScrollBody>
    );
  }

  const reach = watermarkSpan(info.watermarks);
  const releases = groupReleases(info.history_vintages, info.publication_version);
  const disabled = info.health?.quarantined ?? 0;

  return (
    <ListScrollBody className="pt-3">
      <div className="flex flex-col gap-8 pb-8">
        <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2">
          <h2 className="font-medium text-primary text-xl">
            {reach ? `${reach.uneven ? "各数据源截至" : "数据截至"} ${reach.text}` : "尚无可用数据"}
          </h2>
          <p className="text-secondary text-xs tabular-nums">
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
          {sources.length === 0 ? (
            <EmptyPanel text="当前发布没有数据源" />
          ) : (
            <SourceTable domains={info.grantable_sensitivities} sources={sources} />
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

function SourceTable({
  sources,
  domains,
}: {
  sources: readonly WorkspaceSource[];
  domains: readonly GrantableSensitivity[];
}): ReactElement {
  const rolesByTitle = new Map(
    domains.map((domain) => [
      domain.title ?? domain.id,
      domain.allowed_roles?.map((role) => ROLE_LABELS[role]).join("、"),
    ]),
  );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[28%]">名称</TableHead>
          <TableHead className="w-[14%] max-md:hidden">数据粒度</TableHead>
          <TableHead className="w-[16%]">数据截至</TableHead>
          <TableHead className="max-md:hidden">额外保护</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sources.map((source) => (
          <TableRow key={source.id}>
            <TableCell className="whitespace-normal font-book text-primary">
              {source.title}
              <span className="block font-normal text-secondary text-xs md:hidden">
                {[protectionRule(source), ...(source.sensitivity_titles ?? [])]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </TableCell>
            <TableCell className="text-secondary max-md:hidden">
              {TIME_GRAIN_LABELS[source.time_grain]}
            </TableCell>
            <TableCell className="text-secondary tabular-nums">
              {source.watermark ? periodText(source.watermark) : "尚无数据"}
            </TableCell>
            <TableCell className="whitespace-normal text-secondary max-md:hidden">
              <ProtectionRule source={source} />
              {protectionRule(source) && source.sensitivity_titles?.length ? " · " : null}
              {source.sensitivity_titles
                ?.map((title) => {
                  const roles = rolesByTitle.get(title);
                  return roles ? `${title}（仅限${roles}）` : title;
                })
                .join("、")}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ProtectionRule({ source }: { source: WorkspaceSource }): ReactElement | null {
  const rule = protectionRule(source);
  if (!rule) return null;
  const slices = (source.safe_slice_dimensions ?? []).map(
    (name) => source.columns.find((column) => column.name === name)?.title ?? name,
  );
  if (slices.length === 0) return <>{rule}</>;
  return <Explained reason={`只能按${slices.join("、")}拆分`}>{rule}</Explained>;
}

function ReleaseList({ releases }: { releases: readonly ReleaseGroup[] }): ReactElement {
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: "已复制版本标识" }),
  });
  return (
    <ul className="text-sm">
      {releases.map(({ period, vintages, current }) => (
        <li
          className="group flex min-h-11 items-center gap-2.5 border-gray-weaker border-t px-2 first:border-t-0 hover:bg-trans-2"
          key={period}
        >
          <span className="font-book text-primary">{period ?? "其他发布"}</span>
          {current ? <Badge>当前使用</Badge> : null}
          <span className="min-w-0 flex-1 truncate text-secondary text-xs">
            {vintages.length} 次发布
          </span>
          <RowMenu label={`${period ?? "其他"}的发布`} reveal="group">
            <MenuItem onClick={() => copyToClipboard(vintages.join("\n"))}>
              <CopyIcon aria-hidden="true" />
              复制版本标识
            </MenuItem>
          </RowMenu>
        </li>
      ))}
    </ul>
  );
}
