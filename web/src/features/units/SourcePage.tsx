import { periodText, QUANTITY_LABEL } from "@pa/kernel/protocol";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import type { ReactElement } from "react";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { workspaceQueryOptions } from "#/queries";
import {
  Button,
  MetaList,
  RowTitle,
  SheetSection,
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "#/ui/index";
import { CopyIdItem, PageBody, type PageProps } from "./asset_page";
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
  const source = workspace.data?.sources.find((item) => item.id === id);
  if (!source)
    return (
      <PageBody>
        <QueryState query={workspace} />
      </PageBody>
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
      menu={<CopyIdItem id={id} />}
    >
      <SheetSection>
        <MetaList
          items={[
            { label: "数据截至", value: source.watermark && periodText(source.watermark) },
            { label: "数据粒度", value: TIME_GRAIN_LABELS[source.time_grain] },
            {
              label: "隐私保护",
              value: source.k_anonymity ? `少于 ${source.k_anonymity} 人的分组自动隐藏` : null,
            },
            { label: "只能按", value: slices.length ? `${slices.join("、")}拆分` : null },
            { label: "敏感权限", value: source.sensitivity_titles?.join("、") },
          ]}
        />
      </SheetSection>
      {source.withheld_columns.length > 0 ? (
        <SheetSection title="受限字段">
          <MetaList
            items={source.withheld_columns.map((name) => ({
              label: source.withheld_titles?.[name] ?? "未公开的字段",
              value: source.withheld_reasons?.[name] ?? "未获授权",
            }))}
          />
        </SheetSection>
      ) : null}
      <SheetSection
        action={
          <span className="text-secondary text-xs tabular-nums">{source.columns.length} 个</span>
        }
        title="字段"
      >
        <div className="-mx-2">
          <Table>
            <TableBody>
              {source.columns.map((column) => (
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
        </div>
      </SheetSection>
    </PageBody>
  );
}
