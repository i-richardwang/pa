import {
  type CaliberCard,
  type CaliberFormulaRef,
  type CrystalBoxPayload,
  TRUST_BADGE_LABEL,
  versionLabel,
} from "@pa/kernel/protocol";
import { type ReactNode, useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { dotted } from "../compiler/format.ts";
import { periodsInText, periodText } from "../compiler/period.ts";
import { quietButton, tag } from "./control_kit.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { Receipt } from "./Receipt.tsx";

const joined = (...parts: (string | undefined)[]) => dotted(parts.filter((part) => part));

/** What was read, over which time, and by which of a person's organizations it is counted. */
const originOf = ({
  source,
  time_window,
  org_context,
}: Pick<CaliberFormulaRef, "source" | "time_window" | "org_context">) =>
  joined(source, time_window, org_context && `组织归属按${org_context}`);

/** A definition another one is built on, opened where the reader asks for it. */
function FormulaRef({ item }: { item: CaliberFormulaRef }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const origin = originOf(item);
  return (
    <div className={open ? "basis-full" : "min-w-0"}>
      <DisclosureButton
        open={open}
        panelId={id}
        title={`${item.unit_id} ${versionLabel(item)}`}
        onToggle={() => setOpen(!open)}
      >
        <span className="truncate">{item.title}</span>
        {item.status !== "certified" && (
          <span className={tag}>{TRUST_BADGE_LABEL[item.status]}</span>
        )}
      </DisclosureButton>
      {open && (
        <div id={id} className="mt-1 mb-1.5 space-y-1 border-trans-10 border-l pl-3">
          <p className="text-primary">{item.summary}</p>
          {origin && <p>{origin}</p>}
          <FormulaRefs items={item.children ?? []} />
        </div>
      )}
    </div>
  );
}

function FormulaRefs({ items }: { items: readonly CaliberFormulaRef[] }) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 empty:hidden">
      {items.map((item) => (
        <FormulaRef key={`${item.unit_id}@${item.version}:${item.summary}`} item={item} />
      ))}
    </div>
  );
}

function Entry({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd className="text-primary">{children}</dd>
    </>
  );
}

/**
 * What the figures mean, before anything about how they were computed. The card above may have told
 * already how they depart from the official ones.
 */
function ReaderCaliber({ caliber, diffTold }: { caliber: CaliberCard; diffTold: boolean }) {
  const { metrics, exploration_stages: stages = [], scope, filters, notices, watermarks } = caliber;
  const through = Map.groupBy(watermarks, (w) => w.through);
  return (
    <>
      {caliber.diff_highlight && !diffTold && (
        <p className="text-primary">{caliber.diff_highlight}</p>
      )}
      <dl className="grid grid-cols-[fit-content(11.5rem)_minmax(0,1fr)] gap-x-5 gap-y-2.5 @max-sm:grid-cols-1 @max-sm:gap-y-0.5 @max-sm:[&>dt:not(:first-child)]:mt-2">
        {metrics.map((metric) => {
          const origin = originOf(metric);
          return (
            <Entry key={metric.key} term={metric.title}>
              <p>{metric.formula}</p>
              <div className="text-secondary">
                {origin && <p>{origin}</p>}
                <FormulaRefs items={metric.refs} />
              </div>
            </Entry>
          );
        })}
        {scope.length > 0 && <Entry term="统计范围">{scope.join("、")}</Entry>}
        {filters.length > 0 && <Entry term="当前筛选">{filters.join("、")}</Entry>}
        {caliber.time_and_org && (
          <Entry term="时间与归属">{periodsInText(caliber.time_and_org)}</Entry>
        )}
        {watermarks.length > 0 && (
          <Entry term="数据截至">
            {[...through].map(([point, sources]) => (
              <span key={point} className="block tabular-nums">
                {periodText(point)}
                <span className="text-secondary">
                  {" "}
                  {sources.map(({ source }) => source).join("、")}
                </span>
              </span>
            ))}
          </Entry>
        )}
        {stages.map(({ stage, detail }) => (
          <Entry key={stage + detail} term={stage}>
            {detail}
          </Entry>
        ))}
        {notices.length > 0 && (
          <Entry term="注意">
            {notices.map((notice) => (
              <span key={notice} className="block">
                {notice}
              </span>
            ))}
          </Entry>
        )}
      </dl>
    </>
  );
}

const DETAIL_MARK = /^\s*·\s*/;

/** The kernel lists the inner steps of a called metric after the call, each behind a mark. */
function nestSteps(steps: readonly string[]): { text: string; details: string[] }[] {
  const nested: { text: string; details: string[] }[] = [];
  for (const step of steps) {
    const text = step.replace(DETAIL_MARK, "");
    const call = nested.at(-1);
    if (call && text !== step) call.details.push(text);
    else nested.push({ text, details: [] });
  }
  return nested;
}

/** What was run, for whoever has to reproduce it: the steps, the identifiers and the recipe. */
function Computation({
  payload,
  copyText,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
}) {
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const recipeId = useId();
  const { run_id, publication_version, narrative, unit_id, unit_version } = payload;
  const identity = [
    ["指标", `${unit_id} ${versionLabel({ unit_id, version: unit_version })}`],
    ["数据版本", publication_version],
    ["运行", run_id],
  ] as const;
  const copy = (write: NonNullable<CardHost["copyText"]>) =>
    write(identity.map(([name, value]) => `${name} ${value}`).join("\n")).then(setCopied, () =>
      setCopied(false),
    );
  return (
    <div className="space-y-2.5">
      <ol className="list-decimal space-y-1 pl-4">
        {nestSteps(narrative.steps).map(({ text, details }, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 步骤按次序执行，次序就是它们的身份，文字可能重复
          <li key={i}>
            {text}
            {details.length > 0 && (
              <ul className="mt-1 list-disc space-y-1 pl-4 marker:text-tertiary">
                {details.map((detail, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 同上
                  <li key={j}>{detail}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-2xs">
        {identity.map(([name, value]) => (
          <Entry key={name} term={name}>
            <span className="select-all break-all font-mono text-secondary">{value}</span>
          </Entry>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <DisclosureButton
          open={recipeOpen}
          panelId={recipeId}
          onToggle={() => setRecipeOpen(!recipeOpen)}
        >
          计算配方
        </DisclosureButton>
        {copyText && (
          <button
            type="button"
            className={quietButton}
            onClick={() => {
              void copy(copyText);
            }}
          >
            {copied === null ? "复制标识" : copied ? "已复制标识" : "复制失败，请检查剪贴板权限"}
          </button>
        )}
      </div>
      {recipeOpen && (
        <pre
          id={recipeId}
          className="max-h-64 overflow-auto rounded-lg bg-surface-secondary p-3 font-mono text-2xs"
        >
          {JSON.stringify(payload.hybrid_unit, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function CaliberDrawer({
  payload,
  copyText,
  recordsElsewhere = false,
  receipt,
  expanded = false,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
  /** The result has records behind it that this surface does not open. */
  recordsElsewhere?: boolean;
  /** What an action on the card came to; it takes the place of the standing note. */
  receipt?: string | null;
  /** Shown whole, in a popup of its own. */
  expanded?: boolean;
}) {
  const [opened, setOpen] = useState(false);
  const [computationOpen, setComputationOpen] = useState(false);
  const id = useId();
  const computationId = useId();
  const open = expanded || opened;
  return (
    <section className={`@container ${expanded ? "p-1.5" : "shrink-0"}`}>
      {expanded ? (
        <h3 className="font-medium text-primary text-sm">口径说明</h3>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
            口径说明
          </DisclosureButton>
          <Receipt>{receipt}</Receipt>
          {recordsElsewhere && !receipt && (
            <span data-drill-hint="true" className="text-2xs text-secondary">
              实名明细需在 PA Web 控制台查看
            </span>
          )}
        </div>
      )}
      {open && (
        <div id={id} className="max-w-[72ch] space-y-3 pt-2.5 text-secondary text-xs leading-5">
          <ReaderCaliber
            caliber={payload.narrative.caliber}
            diffTold={
              !expanded &&
              !!payload.diff?.changed &&
              payload.diff.summary === payload.narrative.caliber.diff_highlight
            }
          />
          <DisclosureButton
            open={computationOpen}
            panelId={computationId}
            onToggle={() => setComputationOpen(!computationOpen)}
          >
            计算过程与标识
          </DisclosureButton>
          {computationOpen && (
            <div id={computationId}>
              <Computation payload={payload} copyText={copyText} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
