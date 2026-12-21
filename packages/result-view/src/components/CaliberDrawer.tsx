import { TRUST } from "./trust.ts";
import type { CaliberCard, CaliberFormulaRef } from "@pa/kernel/protocol";
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { pill } from "./control_kit.tsx";

function caliberMeta(item: { source?: string; time_window?: string; org_context?: string }) {
  return [item.source, item.time_window, item.org_context].filter(Boolean).join(" · ");
}

function FormulaRef({ item }: { item: CaliberFormulaRef }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const meta = caliberMeta(item);
  return (
    <div className="min-w-0">
      <button
        type="button"
        className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true" className={`size-1.5 rounded-full ${TRUST[item.status].dot}`} />
        {item.title}
        <ChevronDown className={open ? "size-3 rotate-180" : "size-3"} />
      </button>
      {open && (
        <div id={id} className="mt-1 space-y-1 border-trans-10 border-l pl-3">
          <p className="text-primary">
            <span className="mr-1.5 font-mono text-2xs text-secondary">v{item.version}</span>
            {item.summary}
          </p>
          {meta && <p className="text-2xs text-secondary">{meta}</p>}
          {item.children?.map((child) => (
            <FormulaRef key={`${child.unit_id}@${child.version}:${child.summary}`} item={child} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ReaderCaliber({ caliber }: { caliber: CaliberCard }) {
  return (
    <>
      {caliber.diff_highlight && (
        <p className="rounded-lg bg-blue-weaker px-3 py-2 text-blue-strong">
          {caliber.diff_highlight}
        </p>
      )}
      {caliber.metrics.length > 0 && (
        <section className="space-y-2.5">
          <h4 className="font-book text-primary">指标公式</h4>
          {caliber.metrics.map((metric) => {
            const origin = [metric.source, metric.time_window].filter(Boolean).join(" · ");
            return (
              <div key={metric.key} className="space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-book text-primary">{metric.title}</span>
                  {origin && <span className="text-2xs text-secondary">{origin}</span>}
                  {metric.org_context && <span className={pill}>{metric.org_context}</span>}
                </div>
                <p>{metric.formula}</p>
                {metric.refs.length > 0 && (
                  <div className="flex flex-wrap items-start gap-1">
                    {metric.refs.map((item) => (
                      <FormulaRef
                        key={`${item.unit_id}@${item.version}:${item.summary}`}
                        item={item}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
      {!!caliber.exploration_stages?.length && (
        <section className="space-y-1.5">
          <h4 className="font-book text-primary">探索过程</h4>
          {caliber.exploration_stages.map(({ stage, detail }) => (
            <p key={stage + detail}>
              <span className={`${pill} mr-2`}>{stage}</span>
              {detail}
            </p>
          ))}
        </section>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        {caliber.scope.length > 0 && (
          <>
            <dt>统计范围</dt>
            <dd>{caliber.scope.join("、")}</dd>
          </>
        )}
        {caliber.filters.length > 0 && (
          <>
            <dt>当前筛选</dt>
            <dd>{caliber.filters.join("、")}</dd>
          </>
        )}
        {caliber.watermarks.length > 0 && (
          <>
            <dt>数据水位</dt>
            <dd className="tabular-nums">
              {caliber.watermarks.map((w) => `${w.source} · ${w.through}`).join("；")}
            </dd>
          </>
        )}
        <dt>时间与归属</dt>
        <dd>{caliber.time_and_org}</dd>
      </dl>
      {caliber.notices.length > 0 && (
        <section className="rounded-lg bg-surface-secondary p-2">
          <h4 className="font-book text-primary">治理提醒</h4>
          {caliber.notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </section>
      )}
    </>
  );
}

export function CaliberDrawer({
  payload,
  expanded = false,
}: {
  payload: CrystalBoxPayload;
  expanded?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const [expertOpen, setExpertOpen] = useState(false);
  const expertId = useId();
  const [recipeOpen, setRecipeOpen] = useState(false);
  const id = useId();
  const recipeId = useId();
  const numberedSteps = useMemo(() => {
    const counts = new Map<string, number>();
    return payload.narrative.steps.map((text) => {
      const seen = (counts.get(text) ?? 0) + 1;
      counts.set(text, seen);
      return { key: `${text}#${seen}`, text };
    });
  }, [payload.narrative.steps]);
  const recipeJson = useMemo(
    () => (open && expertOpen && recipeOpen ? JSON.stringify(payload.hybrid_unit, null, 2) : ""),
    [payload.hybrid_unit, open, expertOpen, recipeOpen],
  );
  return (
    <section className={expanded ? "px-2" : "shrink-0 border-trans-10 border-t pt-2"}>
      {expanded ? (
        <h3 className="text-sm">口径说明</h3>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="inline-flex cursor-pointer items-center gap-1.5 font-book text-primary text-xs pa-focus"
        >
          口径说明
          <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      )}
      {open && (
        <div id={id} className="space-y-3 pt-2 text-secondary text-xs leading-relaxed">
          <ReaderCaliber caliber={payload.narrative.caliber} />
          <p className="text-2xs tabular-nums">数据版本 {payload.publication_version}</p>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 font-book text-primary pa-focus"
            aria-expanded={expertOpen}
            aria-controls={expertId}
            onClick={() => setExpertOpen(!expertOpen)}
          >
            专家血缘与计算配方
            <ChevronDown className={expertOpen ? "size-3 rotate-180" : "size-3"} />
          </button>
          {expertOpen && (
            <div id={expertId} className="space-y-2">
              <ol className="list-decimal space-y-1 pl-5 text-secondary text-xs">
                {numberedSteps.map((step) => (
                  <li key={step.key}>{step.text}</li>
                ))}
              </ol>
              <button
                type="button"
                aria-expanded={recipeOpen}
                aria-controls={recipeId}
                onClick={() => setRecipeOpen((v) => !v)}
                className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
              >
                查看计算配方
                <ChevronDown
                  className={`size-3 transition-transform ${recipeOpen ? "rotate-180" : ""}`}
                />
              </button>
              {recipeOpen && (
                <pre
                  id={recipeId}
                  className="max-h-64 overflow-auto rounded-lg border border-trans-10 bg-surface-secondary p-3 font-mono text-2xs text-secondary"
                >
                  {recipeJson}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
