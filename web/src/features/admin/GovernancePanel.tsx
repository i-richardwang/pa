import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { formatSensitiveScope, ROLE_LABELS } from "#/features/auth";
import { errorText } from "#/lib/errors";
import { governanceQueryOptions, workspaceQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyPanel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/ui/index";
import { formatAdminDateTime } from "./users_guard";

/** The live publication, source watermarks, sensitivity domains and retained vintages. */
export function GovernancePanel(): ReactElement {
  const governance = useQuery(governanceQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const error = errorText(governance.error);
  const info = governance.data;

  if (error) {
    return (
      <Alert variant="error">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  if (!info) return <LoadingMark className="py-16" />;

  const sourceById = new Map((workspace.data?.sources ?? []).map((source) => [source.id, source]));
  const watermarks = Object.entries(info.watermarks).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className="flex flex-col gap-5">
      {info.health && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Object.entries({
            官方指标: info.health.metrics,
            官方视图: info.health.views,
            回归断言: info.health.assertions,
            隔离异常单元: info.health.quarantined,
          }).map(([label, n]) => (
            <Card key={label}>
              <CardHeader className="p-4">
                <CardDescription>{label}</CardDescription>
                <CardTitle className="font-medium text-2xl tabular-nums">{n}</CardTitle>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="p-4">
            <CardDescription>当前发布版本</CardDescription>
            <CardTitle className="font-medium font-mono text-lg">
              {info.publication_version}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="p-4">
            <CardDescription>发布时间</CardDescription>
            <CardTitle className="font-medium text-lg tabular-nums">
              {formatAdminDateTime(info.published_at)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="p-4">
            <CardDescription>可回放历史版本</CardDescription>
            <CardTitle className="font-medium text-lg tabular-nums">
              {info.history_vintages.length}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader className="p-4">
          <CardTitle render={<h3>数据源水位</h3>} />
          <CardDescription>
            每张数据源已发布到的最新时间点；固定版本的卡片按发布时水位回放。
          </CardDescription>
        </CardHeader>
        {watermarks.length === 0 ? (
          <EmptyPanel text="当前发布没有可见数据源" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>数据源</TableHead>
                <TableHead>隐私层级</TableHead>
                <TableHead>时间粒度</TableHead>
                <TableHead>匿名阈值</TableHead>
                <TableHead>安全切片</TableHead>
                <TableHead>敏感域</TableHead>
                <TableHead className="text-right">水位</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {watermarks.map(([id, watermark]) => {
                const source = sourceById.get(id);
                return (
                  <TableRow key={id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="text-primary">{source?.title ?? id}</span>
                        <span className="font-mono text-secondary text-2xs">{id}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {source ? (
                        <Badge>
                          {source.privacy_tier === "strict_anonymous" ? "强匿名" : "标准"}
                        </Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-secondary">
                      {TIME_GRAIN_LABELS[source?.time_grain ?? ""] ?? "—"}
                    </TableCell>
                    <TableCell>{source?.k_anonymity ?? "—"}</TableCell>
                    <TableCell className="max-w-60 whitespace-normal">
                      {source?.safe_slice_dimensions
                        ?.map((k) => source.columns.find((c) => c.name === k)?.title ?? k)
                        .join("、") || "—"}
                    </TableCell>
                    <TableCell>{source?.sensitivity_titles?.join("、") || "—"}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{watermark}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader className="p-4">
            <CardTitle render={<h3>敏感域</h3>} />
            <CardDescription>可在「成员与权限」中按账号授予。</CardDescription>
          </CardHeader>
          {info.grantable_sensitivities.length === 0 ? (
            <EmptyPanel text="当前治理策略未声明敏感域" />
          ) : (
            <ul className="flex flex-col gap-1 px-4 pb-4">
              {info.grantable_sensitivities.map((domain) => (
                <li className="flex items-center justify-between gap-2 text-xs" key={domain.id}>
                  <span className="flex items-center gap-1.5 text-primary">
                    {domain.title ?? formatSensitiveScope(domain.id)}
                    {domain.allowed_roles ? (
                      <Badge>
                        仅限{domain.allowed_roles.map((r) => ROLE_LABELS[r]).join("、")}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="font-mono text-secondary text-2xs">{domain.id}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader className="p-4">
            <CardTitle render={<h3>历史发布</h3>} />
            <CardDescription>锁定版本的视图与定稿汇报从这些不可变发布回放。</CardDescription>
          </CardHeader>
          {info.history_vintages.length === 0 ? (
            <EmptyPanel text="暂无保留的历史发布" />
          ) : (
            <ul className="flex flex-col gap-1 px-4 pb-4 font-mono text-xs">
              {info.history_vintages.map((vintage) => (
                <li className="flex items-center justify-between" key={vintage}>
                  <span>{vintage}</span>
                  {vintage === info.publication_version ? (
                    <Badge variant="success">当前</Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
