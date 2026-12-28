import {
  aggregateText,
  type Definition,
  degenerateTerms,
  type Field,
  type Figure,
  formatRowStep,
  identityOf,
  isTautologyFormula,
  type MeasureDef,
  type MetricUse,
  resolveLeafLabels,
  type Rows,
  type RowStep,
  type Site,
  stepTerms,
  type Term,
  termChildren,
  type TermContext,
  termText,
  TRUST_BADGE_LABEL,
  unitLabel,
  versionLabel,
  referenceVersion,
} from "@pa/kernel/protocol";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { tag } from "./control_kit.tsx";
import type { OpenMetric } from "./YamlText.tsx";

/** What the parts of a definition can lead to; a called metric's own steps are not the reader's. */
interface Leads {
  currentVersions?: ReadonlyMap<string, string>;
  onOpenMetric?: OpenMetric;
  onJumpStep?: (stepId: string) => void;
}
/** One measure's part of a definition, with what it takes to put its terms in words. */
interface Scope extends Leads {
  shownSource?: string;
  definition: Definition;
  ctx: TermContext;
  /** Keys of figures and measures that kept their name, though they compute something else now. */
  keptNames: ReadonlySet<string>;
  /** Rows figures are summed up from, each told in a place of its own. */
  told: ReadonlySet<string>;
}

const inlineLink =
  "cursor-pointer rounded-xs text-left text-interactive-strong underline-offset-4 hover:underline pa-focus";
const aside = "border-trans-10 border-l pl-3 text-secondary";

function unitText(column: Pick<MeasureDef, "quantity" | "value_unit">): string {
  const unit = column.value_unit;
  const label = unitLabel(column);
  return typeof unit === "object" && unit.scale ? `${unit.symbol}（显示为${label}）` : label;
}

/** One heading of a definition list and what stands under it; nothing when that is empty. */
export function Entry({ term, children }: { term: string; children: ReactNode }) {
  if (Array.isArray(children) ? !children.length : !children) return null;
  return (
    <div className="col-span-2 grid grid-cols-subgrid">
      <dt className="text-secondary">{term}</dt>
      <dd className="min-w-0 space-y-0.5 text-primary">{children}</dd>
    </div>
  );
}
export const Facts = ({ children }: { children: ReactNode }) => (
  <dl className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 empty:hidden">
    {children}
  </dl>
);

/** One fact, leading to the step of the reader's own recipe that decides it. */
function Fact({
  site,
  onJumpStep,
  children,
}: Pick<Leads, "onJumpStep"> & { site: Site; children: ReactNode }) {
  if (!onJumpStep) return <p className="break-words">{children}</p>;
  return (
    <p>
      <button
        type="button"
        title="查看对应的计算步骤"
        onClick={() => onJumpStep(site.via?.[0] ?? site.step)}
        className="max-w-full cursor-pointer break-words rounded-xs text-left decoration-trans-25 underline-offset-4 hover:underline pa-focus"
      >
        {children}
      </button>
    </p>
  );
}

/** Where in the recipe `site` is, through the calls that lead there. */
const placeOf = ({ via = [], step }: Site): string => [...via, step].join(".");

const Kept = () => (
  <span data-name-kept className="ml-1.5 whitespace-nowrap text-2xs text-yellow-strong">
    ⚠ 定义已变，名称沿用
  </span>
);

const Chevron = ({ open }: { open: boolean }) => (
  <ChevronRight
    aria-hidden="true"
    className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "rotate-90" : ""}`}
  />
);

/** The terms a figure is computed from. */
const operandsOf = ({ of, of_b, where }: Figure): Term[] =>
  [of, of_b, where].filter((term) => term !== undefined);

/** The figures and uses `terms` come down to, in the order they are met, each calculation once. */
function leavesOf(terms: readonly Term[], definition: Definition): string[] {
  const leaves = new Map<string | undefined, string>();
  const visit = (term: Term) => {
    if (term.t === "figure" || term.t === "use") {
      const identity = identityOf(definition, term.key);
      if (!leaves.has(identity)) {
        leaves.set(identity, term.key);
        if (term.t === "figure") operandsOf(definition.figures[term.key]!).forEach(visit);
      }
    }
    termChildren(term).forEach(visit);
  };
  terms.forEach(visit);
  return [...leaves.values()];
}

/** Every source a definition ends up reading and the time it is read at, through its calls. */
function sourcesOf({ rows, uses }: Definition): string[] {
  const read = Object.values(rows).flatMap(({ steps }) =>
    steps.flatMap((s) => {
      if (s.r === "read") return `${s.source_title} · ${s.time_label}`;
      return s.r === "survival" ? `${s.target_title} · ${s.time_label}` : [];
    }),
  );
  return [...new Set([...read, ...Object.values(uses).flatMap((use) => sourcesOf(use.reading))])];
}

/** Rows a step refers to; the result of a called metric is told where the metric is. */
const referredRows = (step: RowStep): string[] => {
  if (step.r === "match") return [step.with];
  if (step.r === "union") return step.rows;
  return step.r === "group" && step.of ? [step.of] : [];
};

/** Steps in the order they are taken, each over the other rows it brings in. */
function Steps({
  steps,
  unit,
  ...scope
}: Scope & {
  steps: readonly RowStep[];
  /** What one row stands for. */
  unit: "记录" | "分组";
}) {
  const { definition, ctx, told, onJumpStep } = scope;
  return steps.map((step) => (
    <div key={`${placeOf(step.site)} ${step.r} ${step.fp}`} className="space-y-0.5">
      <Fact site={step.site} onJumpStep={onJumpStep}>
        {formatRowStep(step, ctx, unit)}
      </Fact>
      {step.r === "match" && step.org_context && step.org_context !== definition.org_context && (
        <p className={aside}>组织归属按{step.org_context}</p>
      )}
      {step.r === "survival" && (
        <p className={aside}>
          {step.time_label}
          {step.scope && `，仅含 ${termText(step.scope, ctx)}`}
        </p>
      )}
      {referredRows(step).map((id) => {
        const rows = definition.rows[id];
        const own = rows?.steps.filter((s) => s.r !== "group" || (s.of && !told.has(s.of)));
        if (!rows || !own?.length || told.has(id)) return null;
        return (
          <div key={id} className={`space-y-0.5 ${aside}`}>
            <Steps {...scope} steps={own} unit="记录" />
            <Fields {...scope} fields={fieldsOf(rows, own.flatMap(stepTerms))} />
          </div>
        );
      })}
    </div>
  ));
}

/** The computed columns of `rows` that `terms` read, those behind other columns included. */
function fieldsOf({ fields = {} }: Rows, terms: readonly Term[]): [string, Field][] {
  const met = new Set<string>();
  const visit = (term: Term) => {
    const field = term.t === "field" ? fields[term.key] : undefined;
    if (term.t === "field" && field && !met.has(term.key)) {
      met.add(term.key);
      visit(field.term);
    }
    termChildren(term).forEach(visit);
  };
  terms.forEach(visit);
  return Object.entries(fields).filter(([key]) => met.has(key));
}

/** Computed columns by name; how each comes about waits to be asked for. */
function Fields({ fields, ctx, onJumpStep }: Scope & { fields: readonly [string, Field][] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!fields.length) return null;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${open ? "收起" : "展开"}计算字段的算法`}
        onClick={() => setOpen(!open)}
        className="flex max-w-full cursor-pointer items-center gap-1 rounded-xs text-left pa-focus"
      >
        <span className="min-w-0 break-words">
          {fields.map(([, { title }]) => title).join("、")}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div id={id} className={`space-y-0.5 ${aside}`}>
          {fields.map(([key, { title, term, site }]) => (
            <Fact key={key} site={site} onJumpStep={onJumpStep}>
              {title} = {termText(term, ctx)}
            </Fact>
          ))}
        </div>
      )}
    </>
  );
}

/** The figures a measure sums up from one set of rows, and how those rows come about. */
function RowsBranch({
  rows,
  figures,
  named,
  marked,
  summedAgain,
  ...scope
}: Scope & {
  rows: Rows;
  figures: readonly [string, Figure][];
  /** A lone figure under the measure's own name needs no name of its own. */
  named: boolean;
  marked: boolean;
  summedAgain: ReadonlySet<string>;
}) {
  const { ctx, onJumpStep } = scope;
  const reads = rows.steps.filter((step) => step.r === "read");
  const fields = fieldsOf(rows, [
    ...figures.flatMap(([, figure]) => operandsOf(figure)),
    ...rows.steps.flatMap(stepTerms),
  ]);
  return (
    <Facts>
      <Entry term="统计方式">
        {figures.map(([key, figure]) => {
          const text = aggregateText(figure, ctx);
          const by = summedAgain.has(key) ? figure.by.map(({ title }) => title) : [];
          const unit = named && unitText(figure);
          return (
            <Fact key={key} site={figure.site} onJumpStep={onJumpStep}>
              {named && ctx.labels[key] !== text && (
                <span className="font-book">{ctx.labels[key]}：</span>
              )}
              {by.length > 0 && `先按${by.join("、")}分组，`}
              {text}
              {unit && `，单位 ${unit}`}
              {figure.where && `，仅计 ${termText(figure.where, ctx)}`}
              {!marked && isKept(key, scope) && <Kept />}
            </Fact>
          );
        })}
      </Entry>
      <Entry term="数据来源">
        {reads
          .filter((read) => !scope.shownSource || read.source_title !== scope.shownSource)
          .map((read) => (
            <Fact key={read.fp} site={read.site} onJumpStep={onJumpStep}>
              {read.source_title} · {read.time_label}
            </Fact>
          ))}
      </Entry>
      <Entry term="默认范围">
        {reads.flatMap(({ scope: left }) =>
          left ? [<p key={left.fp}>{termText(left, ctx)}</p>] : [],
        )}
      </Entry>
      <Entry term="处理规则">
        {rows.steps.length > reads.length && (
          <Steps {...scope} steps={rows.steps.filter((step) => step.r !== "read")} unit="记录" />
        )}
      </Entry>
      <Entry term="计算字段">{fields.length > 0 && <Fields {...scope} fields={fields} />}</Entry>
      <Entry term="组织归属">{rows.org_context && <p>{rows.org_context}</p>}</Entry>
    </Facts>
  );
}

/** What a call passes on beyond the columns it groups by, each argument under its title. */
export const argumentsOf = (
  args: MetricUse["bound_args"],
  params?: TermContext["params"],
): string[] =>
  Object.entries(args).flatMap(([key, { title, value, param: name = key }]) => {
    const given = value === undefined ? params : { [name]: value };
    const text = termText({ t: "param", name, title, fp: "" }, { labels: {}, params: given });
    return `${title} = ${text}`;
  });

/** Kept names inside a call, by the keys the called metric's own definition knows them under. */
const keptWithin = (keptNames: ReadonlySet<string>, { site }: MetricUse): ReadonlySet<string> => {
  const prefix = `${placeOf(site)}.`;
  return new Set(
    [...keptNames].flatMap((key) => (key.startsWith(prefix) ? key.slice(prefix.length) : [])),
  );
};

/**
 * Whether what `key` names goes by the name it had. For a call that is one of `shown`, where a
 * figure or measure behind it kept that name.
 */
function isKept(
  key: string,
  { definition, keptNames }: Pick<Scope, "definition" | "keptNames">,
  shown?: readonly string[],
): boolean {
  const use = definition.uses[key];
  if (!use) return keptNames.has(key);
  const names = shown ?? [use.title, use.measure_title];
  const { figures, measures } = use.reading;
  return [...keptWithin(keptNames, use)].some((inner) => {
    const title = figures[inner]?.site.title ?? measures.find((m) => m.key === inner)?.title;
    return title !== undefined && names.includes(title);
  });
}

/** Which metric is called, down to its version: names alone may be shared. */
function versionOf(use: MetricUse, versions?: ReadonlyMap<string, string>) {
  const label = use.local
    ? versionLabel(use)
    : referenceVersion(use.version, versions?.get(use.unit_id));
  return label ? `${use.unit_id} ${label}` : undefined;
}

/** A metric the measure calls: named, and opened where it stands to its own definition. */
function UseBranch({
  use,
  marked,
  startsOpen,
  summedAgain,
  definition,
  ctx,
  keptNames,
  onOpenMetric,
  currentVersions,
  onJumpStep,
}: Scope & { use: MetricUse; marked: boolean; startsOpen: boolean; summedAgain: boolean }) {
  const [open, setOpen] = useState(startsOpen);
  const panelId = useId();
  const { reading, site } = use;
  const [measure] = reading.measures;
  const label = ctx.labels[use.key]!;
  const inner = { ...ctx, labels: resolveLeafLabels(measure, reading) };
  const formula = measure && isDrawn(measure, reading, inner, use.title) && measure.formula;
  const unit = measure && unitText(measure);
  const notes = [
    ...(unit ? [`单位 ${unit}`] : []),
    ...(summedAgain && use.by.length
      ? [`先按${use.by.map(({ title }) => title).join("、")}分组`]
      : []),
    ...argumentsOf(use.bound_args, ctx.params),
  ];
  const elsewhere = reading.org_context !== definition.org_context && reading.org_context;
  const toggle = {
    "aria-expanded": open,
    "aria-controls": panelId,
    onClick: () => setOpen(!open),
  };
  return (
    <div className="group/call space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {onOpenMetric && !use.local ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <button
              type="button"
              title={versionOf(use, currentVersions)}
              className={`${inlineLink} font-book`}
              onClick={() =>
                onOpenMetric({ id: use.unit_id, version: use.version, title: use.title })
              }
            >
              {label}
            </button>
            <button
              type="button"
              aria-label={`${open ? "收起" : "展开"}「${label}」的口径`}
              className="cursor-pointer rounded-xs pa-focus"
              {...toggle}
            >
              <Chevron open={open} />
            </button>
          </span>
        ) : (
          <button
            type="button"
            title={versionOf(use, currentVersions)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-xs text-left font-book text-primary pa-focus"
            {...toggle}
          >
            {label}
            <Chevron open={open} />
          </button>
        )}
        {!marked && isKept(use.key, { definition, keptNames }) && <Kept />}
        {use.status !== "certified" && <span className={tag}>{TRUST_BADGE_LABEL[use.status]}</span>}
        {notes.map((note) => (
          <span key={note} className="text-secondary">
            {note}
          </span>
        ))}
        {onJumpStep && (
          <button
            type="button"
            className="cursor-pointer rounded-xs text-2xs text-secondary opacity-0 hover:text-primary focus-visible:opacity-100 group-hover/call:opacity-100 pointer-coarse:opacity-100 pa-focus"
            onClick={() => onJumpStep(site.via?.[0] ?? site.step)}
          >
            查看步骤
          </button>
        )}
      </div>
      {open ? (
        <div id={panelId}>
          <DefinitionBody
            definition={reading}
            title={use.title}
            params={ctx.params}
            keptNames={keptWithin(keptNames, use)}
            currentVersions={currentVersions}
            onOpenMetric={onOpenMetric}
            nested
          />
        </div>
      ) : (
        <div className="text-secondary">
          {formula && <p>{termText(formula, inner)}</p>}
          <p>{sourcesOf(reading).join("、")}</p>
          {elsewhere && <p>组织归属按{elsewhere}</p>}
        </div>
      )}
    </div>
  );
}

/** Whether a measure's formula says more than the name and the one figure that stand beside it. */
function isDrawn(
  measure: MeasureDef,
  definition: Definition,
  ctx: TermContext,
  title: string,
): boolean {
  const { formula } = measure;
  const names = [title, measure.title];
  if (formula.t === "use" || names.some((name) => isTautologyFormula(measure, definition, name)))
    return false;
  const figure = formula.t === "figure" && definition.figures[formula.key];
  if (figure) names.push(aggregateText(figure, ctx));
  return !names.includes(termText(formula, ctx));
}

const MARK = "\u0000";
/** A formula in words, each metric in it leading to the version it calls. */
function Formula({ formula, onOpenMetric, currentVersions, ...scope }: Scope & { formula: Term }) {
  const { labels, params } = scope.ctx;
  // Keys hold the places of the names, which parts of one calculation share.
  const marked = Object.fromEntries(
    Object.keys(labels).map((key) => [key, `${MARK}${key}${MARK}`]),
  );
  return termText(formula, { labels: marked, params })
    .split(MARK)
    .map((text, i) => {
      const leaf = i % 2 === 1;
      const use = leaf ? scope.definition.uses[text] : undefined;
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: 记号按书写次序排列，同一项可以出现多次
        <span key={i}>
          {use && onOpenMetric && !use.local ? (
            <button
              type="button"
              title={versionOf(use, currentVersions)}
              className={inlineLink}
              onClick={() =>
                onOpenMetric({ id: use.unit_id, version: use.version, title: use.title })
              }
            >
              {labels[text]}
            </button>
          ) : leaf ? (
            labels[text]
          ) : (
            text
          )}
          {leaf && isKept(text, scope) && <Kept />}
        </span>
      );
    });
}

/** What `leaves` are computed from: one part per set of rows, and one per metric called. */
function Branches({
  leaves,
  drawn,
  marked = drawn,
  startsOpen,
  ...scope
}: Scope & {
  leaves: readonly string[];
  /** A formula above names the leaves. */
  drawn: boolean;
  /** What stands above says which names were kept. */
  marked?: boolean;
  startsOpen: boolean;
}) {
  const { definition } = scope;
  const { figures, uses, rows } = definition;
  const operands = leaves.flatMap((key) => (figures[key] ? operandsOf(figures[key]) : []));
  const inner = new Set(leavesOf(operands, definition).map((key) => identityOf(definition, key)));
  const summedAgain = new Set(leaves.filter((key) => inner.has(identityOf(definition, key))));
  const parts = Map.groupBy(leaves, (key) => (uses[key] ? key : figures[key]!.rows));
  return (
    <div
      className={
        parts.size > 1 ? "space-y-3 *:border-trans-10 *:border-l *:pl-3" : "space-y-3 empty:hidden"
      }
    >
      {[...parts].map(([key, held]) => {
        const use = uses[key];
        return use ? (
          <UseBranch
            key={key}
            {...scope}
            use={use}
            marked={marked}
            startsOpen={startsOpen}
            summedAgain={summedAgain.has(key)}
          />
        ) : (
          <RowsBranch
            key={key}
            {...scope}
            rows={rows[key]!}
            figures={held.map((k) => [k, figures[k]!])}
            named={drawn || leaves.length > 1}
            marked={marked}
            summedAgain={summedAgain}
          />
        );
      })}
    </div>
  );
}

function Measure({
  measure,
  title,
  nested,
  ...scope
}: Scope & { measure: MeasureDef; title: string; nested: boolean }) {
  const { definition, ctx, keptNames } = scope;
  const { figures, uses, measures } = definition;
  const { formula } = measure;
  const several = measures.length > 1;
  const leaves = leavesOf([formula], definition);
  const drawn = isDrawn(measure, definition, ctx, title);
  const called = formula.t === "use" ? uses[formula.key] : undefined;
  const named = called?.title === measure.title;
  const source = called?.reading.measures[0];
  const unit = !nested && unitText(measure);
  // A mark goes where the name it is about stands: on the measure unless a part below has it.
  const renamed =
    (formula.t === "use" && !named && isKept(formula.key, scope, [measure.title])) ||
    (keptNames.has(measure.key) && !leaves.some((key) => isKept(key, scope)));
  const grouped = leaves.some((key) => (figures[key] ?? uses[key])!.by.length > 0);
  return (
    <section className="space-y-2.5" aria-label={measure.title}>
      {(renamed || (several && !named) || (drawn && measure.title !== title)) && (
        <h4 className="font-medium text-primary">
          {measure.title}
          {renamed && <Kept />}
        </h4>
      )}
      {unit && (!source || unit !== unitText(source)) && (
        <Facts>
          <Entry term="数值单位">
            <p>{unit}</p>
          </Entry>
        </Facts>
      )}
      {drawn && (
        <p
          data-formula={measure.key}
          className={`text-primary leading-6 ${nested ? "" : "text-[15px] font-medium text-pretty"}`}
        >
          <Formula {...scope} formula={formula} />
        </p>
      )}
      {degenerateTerms(formula).map(({ term, reason }) => (
        <p key={term.fp} data-degenerate className="text-yellow-strong">
          {!grouped && "当前未分组，"}
          {term !== formula && `「${termText(term, ctx)}」中`}
          {reason}
        </p>
      ))}
      {/* One metric called on its own is spelled out; several, or those behind a call, wait. */}
      <Branches
        {...scope}
        leaves={leaves}
        drawn={drawn}
        marked={drawn || renamed}
        startsOpen={!nested && !several}
      />
    </section>
  );
}

/** What a definition computes: every measure's formula over the rows each part is drawn from. */
function DefinitionBody({
  definition,
  title,
  params,
  keptNames,
  nested = false,
  summarized,
  shownSource,
  ...leads
}: Leads &
  Pick<Scope, "definition" | "keptNames"> &
  Pick<TermContext, "params"> & {
    title?: string;
    nested?: boolean;
    summarized?: boolean;
    shownSource?: string;
  }) {
  const { measures, figures, uses, result, org_context } = definition;
  const several = measures.length > 1;
  const told = new Set(Object.values(figures).map(({ rows }) => rows));
  const scopeOf = (measure?: MeasureDef): Scope => {
    const labels = resolveLeafLabels(measure, definition);
    // Only a direct aggregate's source and observation time are present together on the ticket.
    const formula = measure?.formula;
    const rows = formula?.t === "figure" && definition.rows[figures[formula.key]!.rows];
    const single = !several && rows && rows.steps.filter((step) => step.r === "read").length === 1;
    return {
      ...leads,
      definition,
      ctx: { labels, params },
      keptNames,
      told,
      shownSource: single ? shownSource : undefined,
    };
  };
  const whole = scopeOf(several ? undefined : measures[0]);
  const formulas = measures.map(({ formula }) => formula);
  // Leaves come in the order they are met: those only the result is held to follow the measures'.
  const measured = leavesOf(formulas, definition).length;
  const others = leavesOf([...formulas, ...result.flatMap(stepTerms)], definition).slice(measured);
  // What follows one plain list of facts belongs to that list.
  const plain = !several && told.size === 1 && !Object.keys(uses).length;
  return (
    <div className={plain ? "space-y-1.5" : "space-y-3"}>
      {measures.map((measure) => (
        <Measure
          key={measure.key}
          {...(several ? scopeOf(measure) : whole)}
          measure={measure}
          title={(!several && title) || measure.title}
          nested={nested}
        />
      ))}
      <Facts>
        <Entry term="结果处理">
          {result.length > 0 && <Steps {...whole} steps={result} unit="分组" />}
        </Entry>
        <Entry term="组织归属">{!summarized && org_context && <p>{org_context}</p>}</Entry>
      </Facts>
      <Branches {...whole} leaves={others} drawn startsOpen={false} />
    </div>
  );
}

const NONE_KEPT: ReadonlySet<string> = new Set();

/** States what a unit computes: the formula, then for each part of it the rows it is drawn from. */
export function ReadingView({
  reading,
  params,
  title,
  compact = false,
  summarized,
  shownSource,
  keptNames = NONE_KEPT,
  onOpenMetric,
  currentVersions,
  onJumpStep,
}: Leads & {
  reading: Definition;
  /** Values the parameters take: those of a run, or the defaults of a definition. */
  params?: TermContext["params"];
  /** The name the reading goes by; a formula that would only repeat it is left out. */
  title?: string;
  /** Closer lines, for a definition that is one part of what is on show. */
  compact?: boolean;
  summarized?: boolean;
  shownSource?: string;
  /** Keys of the figures and measures a `DefinitionDiff` finds changed under the name they had. */
  keptNames?: ReadonlySet<string>;
}) {
  return (
    <div
      data-reading
      className={`text-xs ${compact ? "space-y-3 leading-[18px]" : "space-y-4 leading-5"}`}
    >
      <DefinitionBody
        definition={reading}
        summarized={summarized}
        shownSource={shownSource}
        title={title}
        params={params}
        keptNames={keptNames}
        currentVersions={currentVersions}
        onOpenMetric={onOpenMetric}
        onJumpStep={onJumpStep}
      />
    </div>
  );
}
