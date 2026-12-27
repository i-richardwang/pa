import { periodText, QUANTITY_LABEL } from "@pa/kernel/protocol";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { workspaceQueryOptions } from "#/queries";
import { PRIVACY_TIER_LABELS } from "#/shared/labels";
import { matches } from "#/shared/catalog";
import {
  Button,
  Magpie,
  MetaList,
  RowTitle,
  SheetSection,
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "#/ui/index";
import { assetLink, PageBody, type PageProps } from "./asset_page";
import { QueryState } from "./QueryState";

type Column = WorkspaceSource["columns"][number];

const SCALAR_LABELS: Record<Column["scalar"], string> = {
  number: "数值",
  string: "文本",
  boolean: "是否",
  date: "日期",
  timestamp: "时间",
};

/** What kind of values a field holds; how a number adds up says more than that it is one. */
const kindOf = ({ quantity, scalar }: Column): string =>
  quantity ? QUANTITY_LABEL[quantity] : SCALAR_LABELS[scalar];

function noteOf(column: Column, source: WorkspaceSource): string | undefined {
  const hierarchyNotes = (source.hierarchies ?? []).flatMap((h) => {
    const idx = h.levels.indexOf(column.name);
    return idx >= 0 ? [`${h.title}第 ${idx + 1} 级`] : [];
  });
  const level =
    hierarchyNotes.length === 0 ? (source.org_hierarchy?.indexOf(column.name) ?? -1) + 1 : 0;
  const notes = [
    column.description,
    ...hierarchyNotes,
    level > 0 ? `组织第 ${level} 级` : undefined,
    column.ordered_values?.join(" → "),
  ].filter(Boolean);
  return notes.length ? notes.join("；") : undefined;
}

/** One source: how recent it is, the privacy rules every query against it obeys, and its fields. */
export function SourcePage({ id, ask }: PageProps): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const [keyword, setKeyword] = useState("");
  const source = workspace.error
    ? undefined
    : workspace.data?.sources.find((item) => item.id === id);
  if (!source)
    return (
      <PageBody>
        <QueryState query={workspace} />
      </PageBody>
    );
  const columns = source.columns.filter((column) =>
    matches(keyword, column.title, column.name, column.description),
  );
  const titleOf = (name: string) => source.columns.find((c) => c.name === name)?.title;
  const slices = source.safe_slice_dimensions?.flatMap((name) => titleOf(name) ?? []) ?? [];
  return (
    <PageBody
      actions={
        ask ? (
          <Button onClick={ask} variant="secondary">
            <SparklesIcon aria-hidden="true" />向 AI 提问
          </Button>
        ) : null
      }
      link={assetLink("/sources", { source: id })}
    >
      <SheetSection>
        <MetaList
          items={[
            { label: "数据截至", value: source.watermark ? periodText(source.watermark) : "未知" },
            { label: "数据粒度", value: TIME_GRAIN_LABELS[source.time_grain] },
            {
              label: "隐私保护",
              value: [
                source.privacy_tier === "strict_anonymous" &&
                  PRIVACY_TIER_LABELS[source.privacy_tier],
                source.k_anonymity && `少于 ${source.k_anonymity} 人的分组自动隐藏`,
              ]
                .filter(Boolean)
                .join(" · "),
            },
            { label: "只能按", value: slices.length ? `${slices.join("、")}拆分` : null },
          ]}
        />
      </SheetSection>
      <SheetSection
        action={
          <span aria-live="polite" className="text-secondary text-caption tabular-nums">
            {columns.length === source.columns.length
              ? columns.length
              : `${columns.length} / ${source.columns.length}`}{" "}
            个
          </span>
        }
        title="字段"
      >
        {source.columns.length > 10 || keyword ? (
          <Magpie.SearchInput
            aria-label="搜索字段"
            onValueChange={setKeyword}
            placeholder="搜索字段名或说明"
            value={keyword}
          />
        ) : null}
        {columns.length > 0 ? (
          <Table aria-label="数据源字段">
            <TableBody>
              {columns.map((column) => (
                <TableRow className="first:border-t-0" key={column.name}>
                  <TableCell className="w-full max-w-0 py-2" title={column.name}>
                    <RowTitle description={noteOf(column, source)} title={column.title} />
                  </TableCell>
                  <TableCell className="py-2 text-right text-secondary text-xs">
                    {kindOf(column)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="py-4 text-caption text-secondary">
            {keyword.trim() ? "没有匹配的字段" : "没有可见字段"}
          </p>
        )}
      </SheetSection>
    </PageBody>
  );
}
