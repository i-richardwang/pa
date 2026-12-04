import { useMemo, useId } from "react";
import { ScanLine } from "lucide-react";
import type { QueryResult } from "@pa/semantic";
import {
  bucketLabel,
  compilePresentation,
  drillCell,
  formatValue,
  periodLabel,
  type DrillAction,
  type Presentation,
  type ViewModel,
} from "./compiler.ts";
import { DataTable } from "./data_table.tsx";
import { EChart } from "./echart.tsx";

export function ScopeBadge({ result }: { result: QueryResult }) {
  const id = useId(),
    m = result.metadata,
    scope = m.org_scope_summary;
  return (
    <div className="rv-scope">
      <button type="button" popoverTarget={id}>
        <ScanLine size={14} /> 数据范围 · {m.as_of_month}
        {m.suppressed_count > 0 && ` · 已保护 ${m.suppressed_count} 项`}
      </button>
      <div id={id} popover="auto" className="rv-details">
        <strong>数据范围</strong>
        <dl>
          <dt>截至月份</dt>
          <dd>{m.as_of_month}</dd>
          <dt>可见组织</dt>
          <dd>
            {scope.kind === "all"
              ? "全部组织"
              : [...(scope.organizations ?? []), ...(scope.department_ids ?? [])].join("、") ||
                "无可见组织"}
          </dd>
          <dt>观测范围</dt>
          <dd>{m.observation_scopes.join("、")}</dd>
          {m.suppressed_count > 0 && (
            <>
              <dt>保护单元格</dt>
              <dd>{m.suppressed_count}</dd>
            </>
          )}
          {result.columns
            .filter((c) => c.role === "measure")
            .map((c) => (
              <div key={c.key}>
                <dt>{c.title}</dt>
                <dd>
                  {(
                    {
                      bucket_end: "期末值",
                      whole_bucket: "整个期间",
                      ytd: "年初至今",
                      rolling: "滚动期间",
                    } as Record<string, string>
                  )[c.value_basis ?? ""] ?? "计算值"}{" "}
                  ·{" "}
                  {[
                    ...new Set(
                      c.periods?.map((b) =>
                        [periodLabel(b.evaluated), b.observation?.occurrence?.title]
                          .filter(Boolean)
                          .join(" · "),
                      ),
                    ),
                  ].join("、") || periodLabel(c.period)}
                </dd>
              </div>
            ))}
        </dl>
      </div>
    </div>
  );
}
export function ReadoutCard({
  model,
  onDrilldown,
}: {
  model: Extract<ViewModel, { type: "kpi" }>;
  onDrilldown?: DrillAction;
}) {
  return (
    <div className="rv-kpis">
      {model.columns.map((c) => {
        const value = model.primary[c.key],
          base = model.baseline?.[c.key];
        const delta = typeof value === "number" && typeof base === "number" ? value - base : null;
        const drill = drillCell(model.result, model.primary, c);
        const idx = Number(model.primary.bucket_idx);
        return (
          <section key={c.key}>
            <small>{c.title}</small>
            <div className="rv-value">
              {drill && onDrilldown ? (
                <button type="button" title="查看构成记录" onClick={() => onDrilldown(drill)}>
                  {formatValue(value, c)}
                </button>
              ) : (
                formatValue(value, c)
              )}
            </div>
            <small>{bucketLabel(c.periods?.[idx] ?? model.result.metadata.buckets[idx])}</small>
            {delta !== null && (
              <span className="rv-delta">
                较对照 {delta > 0 ? "+" : ""}
                {formatValue(delta, {
                  ...c,
                  format: c.format === "percent" ? "percentage_point" : c.format,
                })}
              </span>
            )}
          </section>
        );
      })}
    </div>
  );
}
export function ViewRenderer({
  result,
  presentation,
  scene,
  onDrilldown,
}: {
  result: QueryResult;
  presentation: Presentation;
  scene: "card" | "tile" | "page";
  onDrilldown?: DrillAction;
}) {
  const model = useMemo(() => compilePresentation(result, presentation), [result, presentation]);
  return (
    <section className={`rv-view rv-${scene}`}>
      {model.type === "table" ? (
        <>
          {model.hint && <p className="rv-hint">{model.hint}</p>}
          <DataTable model={model} onDrilldown={onDrilldown} />
        </>
      ) : model.type === "kpi" ? (
        <ReadoutCard model={model} onDrilldown={onDrilldown} />
      ) : (
        <EChart model={model} onDrilldown={onDrilldown} />
      )}
      <ScopeBadge result={result} />
    </section>
  );
}
