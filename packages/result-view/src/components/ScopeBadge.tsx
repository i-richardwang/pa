import { ScanLine } from "lucide-react";
import { useId } from "react";
import { periodLabel, valueBasisLabels } from "../compiler/format.ts";

import type { CompiledView } from "../compiler/index.ts";

export function ScopeBadge({ compiled: { result, userNotes } }: { compiled: CompiledView }) {
  const id = useId();
  const m = result.metadata;
  const scope = m.org_scope_summary;
  const measures = result.columns.filter((c) => c.role === "measure");
  const protectedRules = measures.filter(
    (c) => typeof c.minimum_support === "number" && c.minimum_support > 0,
  );
  return (
    <div className="rv-scope inline-flex shrink-0 items-center">
      <button
        type="button"
        popoverTarget={id}
        className="pa-focus inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-trans-10 bg-transparent px-2.5 text-secondary text-2xs transition-colors hover:border-trans-15 hover:text-primary"
      >
        <ScanLine aria-hidden="true" className="size-3.5 shrink-0" />
        <span>
          数据范围 · {m.as_of_month}
          {m.suppressed_count > 0 && ` · 已保护 ${m.suppressed_count} 项`}
        </span>
      </button>
      <div
        id={id}
        popover="auto"
        className="rv-details m-auto max-h-[min(70vh,28rem)] w-[min(92vw,26rem)] overflow-y-auto rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary text-2xs shadow-md"
      >
        <strong className="block font-book text-primary text-xs">数据范围</strong>
        <dl className="mt-3 space-y-2">
          <div className="grid grid-cols-[5.5rem_1fr] gap-2">
            <dt className="text-secondary">截至月份</dt>
            <dd className="text-primary tabular-nums">{m.as_of_month}</dd>
          </div>
          <div className="grid grid-cols-[5.5rem_1fr] gap-2">
            <dt className="text-secondary">可见组织</dt>
            <dd className="text-primary">
              {scope.kind === "all"
                ? "全部组织"
                : [...(scope.organizations ?? []), ...(scope.department_ids ?? [])].join("、") ||
                  "无可见组织"}
            </dd>
          </div>
          {m.observation_scopes.length > 0 && (
            <div className="grid grid-cols-[5.5rem_1fr] gap-2">
              <dt className="text-secondary">观测范围</dt>
              <dd className="text-primary">{m.observation_scopes.join("、")}</dd>
            </div>
          )}
          {m.suppressed_count > 0 && (
            <div className="grid grid-cols-[5.5rem_1fr] gap-2">
              <dt className="text-secondary">保护单元格</dt>
              <dd className="text-primary tabular-nums">{m.suppressed_count}</dd>
            </div>
          )}
          {protectedRules.length > 0 && (
            <div className="grid grid-cols-[5.5rem_1fr] gap-2">
              <dt className="text-secondary">隐私保护阈值</dt>
              <dd className="text-primary">
                {protectedRules
                  .map((c) => `${c.title}（少于 ${c.minimum_support} 人时隐藏）`)
                  .join("；")}
              </dd>
            </div>
          )}
          {userNotes.map((note) => (
            <div key={note.member} className="grid grid-cols-[5.5rem_1fr] gap-2">
              <dt className="text-secondary">{note.title}</dt>
              <dd className="text-primary">{note.text}</dd>
            </div>
          ))}
          {measures.map((c) => (
            <div key={c.key} className="space-y-0.5 border-trans-10 border-t pt-2">
              <dt className="font-book text-primary">{c.title}</dt>
              <dd className="text-gray-stronger">
                {c.value_basis ? valueBasisLabels[c.value_basis] : "计算值"} ·{" "}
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
              {c.formula_summary && (
                <dd className="text-secondary text-2xs">{`公式口径：${c.formula_summary}`}</dd>
              )}
              {typeof c.minimum_support === "number" && c.minimum_support > 0 && (
                <dd className="text-secondary text-2xs">
                  {`最小样本保护：少于 ${c.minimum_support} 人时不展示`}
                </dd>
              )}
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
