import { matches, matchedDescription } from "#/shared/catalog";
import { periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo, useState } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { workspaceQueryOptions } from "#/queries";
import { ListTable, TableBody, TableHead, TableHeader, TableRow } from "#/ui/index";
import { AssetSheet } from "#/shared/assets/AssetSheet";
import {
  ListTab,
  NameHead,
  AssetRow,
  type TabFrame,
  TextCell,
  WIDE_ONLY,
} from "#/shared/assets/list_kit";
import { type AssetPage, filterSources, type UnitsNavigation } from "#/shared/assets/units_model";

export function SourcesTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const [picked, setPage] = useState<AssetPage>();
  const linked =
    frame.linked && workspace.data?.sources?.find((item) => item.id === frame.linked?.id);
  const page =
    picked ?? (linked && { kind: "source" as const, id: linked.id, title: linked.title });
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
        <ListTable>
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
                onOpen={() => setPage({ kind: "source", id: source.id, title: source.title })}
                title={source.title}
                description={
                  matches(frame.keyword, source.title)
                    ? undefined
                    : matchedDescription(frame.keyword, source.description) ||
                      source.columns
                        .filter((c) => matches(frame.keyword, c.title))
                        .map((c) => c.title)
                        .join("、") ||
                      matchedDescription(frame.keyword, source.id)
                }
              >
                <TextCell className={WIDE_ONLY}>{source.columns.length} 个</TextCell>
                <TextCell className={WIDE_ONLY}>
                  {TIME_GRAIN_LABELS[source.time_grain] ?? "—"}
                </TextCell>
                <TextCell>{source.watermark ? periodText(source.watermark) : "—"}</TextCell>
              </AssetRow>
            ))}
          </TableBody>
        </ListTable>
      </ListTab>
      {page ? (
        <AssetSheet
          key={page.id}
          close={() => {
            setPage(undefined);
            frame.linked?.close();
          }}
          navigation={navigation}
          root={page}
        />
      ) : null}
    </>
  );
}
