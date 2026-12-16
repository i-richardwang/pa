import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { z } from "zod";
import { WidgetActionButton, WidgetLoadingMark } from "./primitives.tsx";

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

// 与 server/src/kernel/drilldown.ts 的 DrilldownPage 保持一致；逐人记录只经由 _meta.payload 到达。
export const crystalRecordsPageSchema = z.object({
  run_id: z.string(),
  title: z.string(),
  total_matched: z.number().int().min(0),
  offset: z.number().int().min(0),
  limit: z.number().int().min(1),
  has_more: z.boolean(),
  publication_version: z.string(),
  columns: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      scalar: z.enum(["string", "number", "boolean", "date", "timestamp"]),
    }),
  ),
  rows: z.array(z.record(z.string(), scalar)),
});
export type CrystalRecordsPage = z.infer<typeof crystalRecordsPageSchema>;

function display(value: z.infer<typeof scalar> | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

export function CrystalRecords({
  contextLabel,
  page,
  loading,
  error,
  onBack,
  onPage,
}: {
  contextLabel: string;
  page: CrystalRecordsPage | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onPage: (offset: number) => void;
}) {
  const from = page?.rows.length ? page.offset + 1 : 0;
  const to = page ? page.offset + page.rows.length : 0;
  const entries = (page?.rows ?? []).map((row, i) => ({ row, position: (page?.offset ?? 0) + i }));
  return (
    <section className="overflow-hidden rounded-xl border border-trans-10 bg-surface-primary">
      <header className="flex flex-wrap items-center justify-between gap-2 border-trans-10 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <WidgetActionButton onClick={onBack}>
            <ArrowLeft />
            返回结果
          </WidgetActionButton>
          <span className="truncate text-secondary text-2xs">{contextLabel}</span>
        </div>
        {page && (
          <span className="text-secondary text-2xs tabular-nums">
            共 {page.total_matched} 条 · 第 {from}–{to} 条
          </span>
        )}
      </header>
      {error ? (
        <p role="alert" className="px-4 py-6 text-center text-negative text-xs">
          {error}
        </p>
      ) : !page ? (
        <div className="h-40">
          <WidgetLoadingMark label="正在读取构成记录" />
        </div>
      ) : page.rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-secondary text-xs">该单元格没有可查看的记录</p>
      ) : (
        <div className={`max-h-[28rem] overflow-auto ${loading ? "opacity-60" : ""}`}>
          <table className="w-full border-collapse text-xs tabular-nums">
            <thead className="sticky top-0 bg-surface-secondary">
              <tr>
                {page.columns.map((c) => (
                  <th
                    key={c.key}
                    className={`px-3 py-2 font-book text-secondary ${c.scalar === "number" ? "text-right" : "text-left"}`}
                  >
                    {c.title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map(({ row, position }) => (
                <tr key={position} className="border-trans-10 border-t">
                  {page.columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-3 py-1.5 text-primary ${c.scalar === "number" ? "text-right" : "text-left"}`}
                    >
                      {display(row[c.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {page && (page.offset > 0 || page.has_more) && (
        <footer className="flex justify-end gap-2 border-trans-10 border-t px-4 py-2">
          <WidgetActionButton
            disabled={loading || page.offset === 0}
            onClick={() => onPage(Math.max(0, page.offset - page.limit))}
          >
            <ChevronLeft />
            上一页
          </WidgetActionButton>
          <WidgetActionButton
            disabled={loading || !page.has_more}
            onClick={() => onPage(page.offset + page.limit)}
          >
            下一页
            <ChevronRight />
          </WidgetActionButton>
        </footer>
      )}
    </section>
  );
}
