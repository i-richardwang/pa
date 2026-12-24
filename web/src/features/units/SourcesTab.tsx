import { periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo, useState } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { workspaceQueryOptions } from "#/queries";
import { PRIVACY_TIER_LABELS } from "#/shared/labels";
import { Badge, Table, TableBody, TableHead, TableHeader, TableRow } from "#/ui/index";
import { AssetSheet } from "./AssetSheet";
import { ListTab, NameHead, AssetRow, type TabFrame, TextCell, WIDE_ONLY } from "./list_kit";
import { type AssetPage, filterSources, type UnitsNavigation } from "./units_model";

export function SourcesTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const [page, setPage] = useState<AssetPage>();
  const rows = useMemo(
    () => filterSources(workspace.data?.sources ?? [], frame.keyword),
    [workspace.data, frame.keyword],
  );

  return (
    <>
      <ListTab
        empty={{ text: "没有你可以查看的数据源" }}
        frame={frame}
        noun="数据源"
        query={workspace}
        shown={rows.length}
        total={workspace.data?.sources.length ?? 0}
        unit="个数据源"
      >
        <Table>
          <TableHeader>
            <TableRow>
              <NameHead>数据源</NameHead>
              <TableHead className={WIDE_ONLY}>字段</TableHead>
              <TableHead className={WIDE_ONLY}>数据粒度</TableHead>
              <TableHead>数据截至</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((source) => (
              <AssetRow
                key={source.id}
                mark={
                  source.privacy_tier === "strict_anonymous" ? (
                    <Badge>{PRIVACY_TIER_LABELS[source.privacy_tier]}</Badge>
                  ) : null
                }
                onOpen={() => setPage({ kind: "source", id: source.id, title: source.title })}
                title={source.title}
              >
                <TextCell className={WIDE_ONLY}>
                  {source.columns.length} 个
                  {source.withheld_columns.length > 0
                    ? `，另有 ${source.withheld_columns.length} 个受限`
                    : null}
                </TextCell>
                <TextCell className={WIDE_ONLY}>
                  {TIME_GRAIN_LABELS[source.time_grain] ?? "—"}
                </TextCell>
                <TextCell>{source.watermark ? periodText(source.watermark) : "—"}</TextCell>
              </AssetRow>
            ))}
          </TableBody>
        </Table>
      </ListTab>
      {page ? (
        <AssetSheet close={() => setPage(undefined)} navigation={navigation} root={page} />
      ) : null}
    </>
  );
}
