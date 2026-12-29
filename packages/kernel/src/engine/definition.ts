// The definition tree of a checked graph. One resolver, `term`, says what any column of any step
// stands for; figures, computed columns and rows are found on the way and kept by the step that
// makes them. Definitions of the units a graph calls are read by a reader of their own, over the
// same graph, so what a call computes has the same `fp` as its steps written out.

import {
  columnTitles,
  identityOf,
  referredRows,
  termChildren,
  stepTerms,
  termText,
  type BoundArg,
  type Definition,
  type Field,
  type Figure,
  type Fp,
  type MeasureDef,
  type MetricUse,
  type NamedColumn,
  type OrderTerm,
  type Rows,
  type RowStep,
  type Site,
  type Term,
} from "../protocol/reading.ts";
import { canonical, type OrderSpec } from "../protocol/schema_primitives.ts";
import { own } from "../protocol/types.ts";
import type { ViewMetricRef } from "../protocol/view_spec.ts";
import { entityKey, type SourceSpec } from "./catalog.ts";
import type { CheckedGraph, CheckedNode, DefinedGraph } from "./check_context.ts";
import { digestNodes, fingerprint, rawUnit, sourceFingerprint } from "./digest.ts";
import { additionalGroups } from "./grouping.ts";
import { formatTimeBinding } from "./expr_parser.ts";
import { formatCallArg } from "./hybrid.ts";
import {
  exprColumns,
  measureValueColumn,
  nodeInputs,
  type AggregateNode,
  type AnalysisUnit,
  type AttachSurvivalNode,
  type DerivedColumn,
  type Expr,
  type GraphNode,
  type JoinKeyPair,
  type JoinNode,
  type LeafMeasure,
  type MeasureSpec,
  type SurveySummarizeNode,
  type WindowNode,
} from "./ir.ts";
import type { CalledUnit } from "./linker.ts";
import { outputTitle } from "./naming.ts";
import type { HorizonGuard, TimeBinding } from "./temporal.ts";
import {
  CLOCK_TERM,
  conditionsOf,
  literalTerm,
  opTerm,
  ratioTerm,
  TermWriter,
  unorderedFps,
} from "./terms.ts";
import { timeLabel } from "./time_label.ts";
import { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";

type Graph = DefinedGraph | CheckedGraph;

/** The argument values of the root metric or one of its calls, under the same bindings. */
export function boundArguments(
  { unit, params }: Graph,
  callee?: CalledUnit,
): MetricUse["bound_args"] {
  const bound = (callee ?? unit).params.map(
    ({ name, title, type, default: preset }): [string, BoundArg] => {
      const label = { title, type };
      if (!callee) {
        const value = own(params, name);
        return [
          name,
          {
            ...label,
            value,
            ...(preset != null && { has_default: true as const }),
          },
        ];
      }
      const arg = own(callee.args, name);
      if (!arg) return [name, { ...label, value: preset ?? null }];
      const param =
        arg.kind === "param" ? arg.name : arg.kind === "param_ref" ? arg.param : undefined;
      if (!param) return [name, { ...label, value: formatCallArg(arg) }];
      const value = own(params, param);
      return [name, { ...label, ...(value !== undefined && { value }), param }];
    },
  );
  return Object.fromEntries(bound);
}

function metricGrouping(graph: Graph, callee?: CalledUnit): MetricUse["grouping"] {
  const forwarded = callee?.group_by === "group_by";
  const value = Array.isArray(callee?.group_by)
    ? callee.group_by
    : additionalGroups(graph.group_by, callee?.fixed);
  const required = value.filter((key) => graph.required_dimensions.has(key));
  return { value, ...(required.length && { required }), ...(forwarded && { forwarded: true }) };
}

/** `RowStep` before it is placed and fingerprinted. */
type Content<S> = S extends unknown ? Omit<S, "fp" | "site"> : never;
type StepContent = Content<RowStep>;

/** Columns that build on each other can multiply a formula past what anyone reads. */
const MAX_TERMS = 300;

const KEEPS = {
  full: "both",
  left: "left",
  inner: "matched",
  semi: "present",
  anti: "absent",
} as const satisfies Record<JoinNode["join_type"], string>;

/** The inputs whose rows a step passes on: what a semi or anti join matches against, it does not. */
const rowInputs = (node: GraphNode): string[] =>
  node.op === "join" && (node.join_type === "semi" || node.join_type === "anti")
    ? [node.left]
    : nodeInputs(node);

const dimensionsOf = (c: CheckedNode): NamedColumn[] =>
  Object.entries(c.type.columns)
    .filter(([, column]) => column.role === "dimension")
    .map(([column, { title }]) => ({ column, title }));

/** What every reader of one graph shares. */
class Shared {
  readonly byId: ReadonlyMap<string, CheckedNode>;
  readonly digests: ReadonlyMap<string, Fp>;
  private readonly aggregated = new Map<string, boolean>();
  private readonly sizes = new WeakMap<Term, number>();

  constructor(readonly g: Graph) {
    this.byId = new Map(g.nodes.map((c) => [c.node.id, c]));
    this.digests = digestNodes(
      g.nodes.map(({ linked: node, alias_of, origin }) => ({ node, alias_of, origin })),
      g.catalog,
    );
  }

  at(id: string): CheckedNode {
    return this.byId.get(id)!;
  }

  /** Whether some step has aggregated the rows leaving node `id`. */
  isAggregated(id: string): boolean {
    const known = this.aggregated.get(id);
    if (known !== undefined) return known;
    const { alias_of, node } = this.at(id);
    const inputs = alias_of ? [alias_of] : rowInputs(node);
    const answer =
      node.op === "aggregate" ||
      node.op === "survey_summarize" ||
      inputs.some((input) => this.isAggregated(input));
    this.aggregated.set(id, answer);
    return answer;
  }

  size(term: Term): number {
    const known = this.sizes.get(term);
    if (known !== undefined) return known;
    let size = 1;
    for (const child of termChildren(term)) {
      size = Math.min(MAX_TERMS + 1, size + this.size(child));
      if (size > MAX_TERMS) break;
    }
    this.sizes.set(term, size);
    return size;
  }
}

/** What a figure or a group step groups by. */
interface Grouping {
  fp: Fp;
  /** The columns as written, and the parameter that brings the others. */
  written: string;
  by: Term[];
}

/** Reads the unit whose output is `output`, `depth` calls below the root of the graph. */
export class DefinitionReader {
  private readonly terms = new Map<string, Term>();
  readonly figures = new Map<string, Figure>();
  readonly fields = new Map<string, Field>();
  readonly uses = new Map<string, MetricUse>();
  /** Every set of rows met, by its id. */
  readonly rowsById = new Map<string, Rows>();
  /** By figure or group step. */
  readonly groupings = new Map<object, Grouping>();
  /** The read behind a source column or a step that reads a source, by the `fp` of either. */
  readonly readBy = new Map<Fp, Fp>();
  /** Where what a call stands for is read, by use key or by the group step of its result. */
  private readonly called = new Map<
    string | object,
    { unit_id: string; output: string; measure: string }
  >();
  /** Cohort call node behind a `use` key, to prove when a `matched` wraps an unmodified call. */
  private readonly callNodeId = new Map<string, string>();
  /** `matched` terms that wrap a direct unmodified `use` on unshifted keys with no extra filters. */
  private readonly plainMatched = new WeakSet<Term>();
  /** Cohort call metadata behind a stub `group` step so kept stubs never drop their `MetricUse`. */
  private readonly groupCalls = new Map<
    object,
    { node: CheckedNode; output: string; callee: CalledUnit }
  >();
  /** Left and right IR node ids for a `match` step, resolved to unique leaf refs once kept. */
  private readonly matchSides = new Map<object, { left: string; right: string }>();
  /** Original DAG term behind an `elided` placeholder so `keep()` retains reachable leaves in O(V). */
  private readonly elidedTerms = new WeakMap<Term, Term>();
  private readonly built = new Map<string, Rows>();
  private readonly callees = new Map<string, DefinitionReader>();
  private readonly titles = new Map<string, string[]>();
  private readonly whole = new Map<string, boolean>();
  private readonly grouped: boolean;

  constructor(
    private readonly shared: Shared,
    readonly output: CheckedNode,
    private readonly depth: number,
  ) {
    this.grouped = dimensionsOf(output).length > 0;
  }

  /** The measure behind a use, in the steps of the unit it calls. */
  behind(use: string): Term {
    const { output, measure } = this.called.get(use)!;
    return this.term(output, measure);
  }
  /** The metric whose result `rows` are. */
  metricOf(rows: Rows): string | undefined {
    return this.called.get(rows.steps[0]!)?.unit_id;
  }
  /** The steps of a set of rows; those of a called metric's result are the called unit's. */
  stepsOf(rows: Rows): RowStep[] {
    const [first, ...rest] = rows.steps;
    const called = first && this.called.get(first);
    return called ? [...this.stepsOf(this.rows(called.output)), ...rest] : rows.steps;
  }

  // Where things are written.

  private path({ origin, node }: CheckedNode): { step: string; via: string[] } {
    if (!origin) return { step: node.id, via: [] };
    return { step: origin.authored_step, via: origin.call_path.slice(this.depth) };
  }
  private idOf(c: CheckedNode): string {
    const { step, via } = this.path(c);
    return [...via, step].join(".");
  }
  private site(c: CheckedNode, title = c.node.label): Site {
    const { step, via } = this.path(c);
    const name = title?.trim();
    return { step, ...(via.length && { via }), ...(name && { title: name }) };
  }

  // What a column stands for.

  /** What the column `name` of node `id` stands for. */
  term(id: string, name: string): Term {
    const key = `${id} ${name}`;
    const known = this.terms.get(key);
    if (known) return known;
    const term = this.resolve(this.shared.at(id), name);
    this.terms.set(key, term);
    return term;
  }

  private resolve(c: CheckedNode, name: string): Term {
    const { node, alias_of, callee, join } = c;
    if (name === CLOCK_LABEL || name === CLOCK_POINT) return CLOCK_TERM;
    if (alias_of && callee) {
      const measured = own(c.type.columns, name)?.role === "measure";
      return measured && c.type.layer === "cohort"
        ? this.use(c, alias_of, callee, name)
        : this.term(alias_of, name);
    }
    switch (node.op) {
      case "scan":
        return this.sourceColumn(c, name);
      case "survey_summarize": {
        const m = own(node.measures, name);
        return m ? this.measure(c, node, m, name) : this.answer(c, node, name);
      }
      case "aggregate": {
        const m = own(node.measures, name);
        return m ? this.measure(c, node, m, name) : this.term(node.input, name);
      }
      case "derive": {
        const def = own(node.columns, name);
        if (!def) return this.term(node.input, name);
        return this.computed(c, name, def, this.writer(node.input).expr(def.expr));
      }
      case "window": {
        const fn = own(node.functions, name);
        if (!fn) return this.term(node.input, name);
        return this.computed(c, name, fn, this.windowed(node, fn));
      }
      case "select": {
        const item = node.columns.find((x) => (x.as ?? x.column) === name);
        const term = this.term(node.input, item?.column ?? name);
        return item?.title && term.t === "column" ? { ...term, title: item.title } : term;
      }
      case "join": {
        if (join?.horizon?.flag === name) return this.maturity(c, node.horizon_guard!, node.left);
        const right = join?.right_columns.find((x) => x.to === name);
        if (!right) {
          const term = this.term(node.left, name);
          const kept = node.join_type !== "full" || node.on.some((pair) => pair.left === name);
          return kept || this.isWhole(node.left, name) ? term : this.matched(term, [], node.left);
        }
        const term = this.term(node.right, right.from);
        const on = this.pairs(node, node.on);
        if (node.join_type !== "inner" && !this.isWhole(node.right, right.from))
          return this.matched(term, on, node.right);
        if (this.shared.isAggregated(node.right) && !moved(on).length) return term;
        return this.found(node.left, term, on, node.right);
      }
      case "attach_survival": {
        if (join?.horizon?.flag === name) return this.maturity(c, node.horizon_guard!, node.input);
        const right = join?.right_columns.find((x) => x.to === name);
        if (!right) return this.term(node.input, name);
        return this.found(node.input, this.sourceColumn(c, right.from), this.subjects(c, node));
      }
      case "union": {
        const branches = node.inputs.map((input) => this.term(input, name));
        const [first, ...rest] = branches;
        if (rest.every((t) => t.fp === first!.fp)) return first!;
        const combined = opTerm("union", branches);
        if (
          this.shared.size(combined) <= MAX_TERMS &&
          !branches.some((branch) => branch.t === "elided")
        )
          return combined;
        return this.elide(c, combined);
      }
      case "call":
        throw new Error("A call is read through its callee");
      default:
        return this.term(node.input, name);
    }
  }

  private writer(input: string): TermWriter {
    return new TermWriter(
      (name) => this.term(input, name),
      (name) => this.param(name),
    );
  }

  private param(name: string): Term {
    const title = this.shared.g.param_defs.find((p) => p.name === name)?.title ?? name;
    return { t: "param", name, title, fp: fingerprint(["param", name]) };
  }

  /** A read as content: which source, and when. */
  private read(c: CheckedNode, time: TimeBinding): Fp {
    return fingerprint([sourceFingerprint(this.shared.g.catalog, c.scan!.source.id), time]);
  }

  private sourceColumn(c: CheckedNode, name: string): Term {
    const { source } = c.scan!;
    if (!("time" in c.node)) throw new Error("Only a read brings source columns");
    const title = own(source.columns, name)?.title ?? own(c.type.columns, name)?.title ?? name;
    const read = this.read(c, c.node.time);
    const fp = fingerprint(["column", read, name]);
    this.readBy.set(fp, read);
    return { t: "column", source: source.id, column: name, title, fp };
  }

  /** A survey's own column, before its answers are summed up. */
  private answer(c: CheckedNode, node: SurveySummarizeNode, name: string): Term {
    const def = own(node.answer_derive ?? {}, name);
    if (!def) return this.sourceColumn(c, name);
    return this.field(c, name, def, this.answers(c, node).expr(def.expr));
  }
  private answers(c: CheckedNode, node: SurveySummarizeNode): TermWriter {
    return new TermWriter(
      (name) => this.answer(c, node, name),
      (name) => this.param(name),
    );
  }

  /** A computed column: named and kept with its rows, or part of the formula once aggregated. */
  private computed(
    c: CheckedNode,
    name: string,
    def: Pick<DerivedColumn, "title">,
    term: Term,
  ): Term {
    if (!this.shared.isAggregated(c.node.id)) {
      const copied = term.t === "column" || term.t === "field";
      if (copied && term.t === "column" && def.title) return { ...term, title: def.title };
      return copied ? term : this.field(c, name, def, term);
    }
    if (this.shared.size(term) <= MAX_TERMS) return term;
    return this.elide(c, term);
  }

  private elide(c: CheckedNode, term: Term): Term {
    const placeholder: Term = { t: "elided", step: this.idOf(c), fp: term.fp };
    this.elidedTerms.set(placeholder, term);
    return placeholder;
  }

  private field(c: CheckedNode, name: string, def: Pick<DerivedColumn, "title">, term: Term): Term {
    const key = `${this.idOf(c)}.${name}`;
    const site = this.site(c, def.title);
    const title = site.title ?? termText(term, { labels: this.names() });
    if (!this.fields.has(key)) this.fields.set(key, { fp: term.fp, site, title, term });
    return { t: "field", key, fp: term.fp };
  }

  /** Names of what has been read so far. */
  private names(): Record<string, string> {
    return Object.fromEntries([
      ...[...this.fields].map(([key, { title }]) => [key, title]),
      ...[...this.uses].map(([key, { title }]) => [key, title]),
      ...[...this.figures].flatMap(([key, { site }]) => (site.title ? [[key, site.title]] : [])),
    ]);
  }

  private maturity(c: CheckedNode, guard: HorizonGuard, input: string): Term {
    const { anchor_col, amount, unit } = guard;
    const due = opTerm("date_add", [
      this.term(input, anchor_col),
      literalTerm(amount),
      literalTerm(unit),
    ]);
    const title = "观测期已成熟";
    return this.computed(c, c.join!.horizon!.flag!, { title }, opTerm(">=", [CLOCK_TERM, due]));
  }

  private windowed(node: WindowNode, fn: WindowNode["functions"][string]): Term {
    const partition = node.partition_by.map((column) => this.term(node.input, column));
    const order = this.ordered(node.input, node.order_by);
    const of = fn.column ? this.term(node.input, fn.column) : undefined;
    const { offset, frame } = fn;
    const over = [unorderedFps(partition), order.map((o) => [o.term.fp, o.direction])];
    return {
      t: "window",
      fn: fn.fn,
      ...(of && { of }),
      partition,
      order,
      ...(offset !== undefined && { offset }),
      ...(frame && { frame }),
      fp: fingerprint(["window", fn.fn, of?.fp, over, offset, frame, this.rows(node.input).fp]),
    };
  }

  private ordered(input: string, order: readonly OrderSpec[]): OrderTerm[] {
    return order.map(({ column, direction }) => ({ term: this.term(input, column), direction }));
  }

  /**
   * `term` as a join over the keys `on` brings it, from node `from` where that is one, to the rows
   * leaving node `id`. Where these hold the same thing for themselves, or another by its name, such
   * as last month's figure beside this month's, the two are told apart.
   */
  private found(id: string, term: Term, on: [Term, Term][], from?: string): Term {
    const same = (t: Term): boolean =>
      t.fp === term.fp ||
      (t.t === "column" && term.t === "column" && t.title === term.title) ||
      termChildren(t).some(same);
    const columns = Object.keys(this.shared.at(id).type.columns);
    return columns.some((name) => same(this.term(id, name))) ? this.matched(term, on, from) : term;
  }

  /**
   * `term` as the row a join found holds it, and empty where it found none. Which rows it could find
   * is part of what it is: those leaving node `from`, told by what these were filtered to.
   */
  private matched(term: Term, on: [Term, Term][], from?: string): Term {
    const rows = from === undefined ? undefined : this.rows(from);
    const kept =
      from !== undefined && this.shared.isAggregated(from)
        ? rows!.steps.flatMap((step) => (step.r === "filter" ? conditionsOf(step.where) : []))
        : [];
    const shifted = moved(on);
    const content = ["matched", term.fp, rows?.fp, pairsContent(shifted)];
    const wrapped = opTerm("matched", [term, ...kept], content);
    if (term.t === "use" && rows && !kept.length && !shifted.length) {
      const callId = this.callNodeId.get(term.key);
      if (callId && rows.id === this.rows(callId).id) this.plainMatched.add(wrapped);
    }
    return wrapped;
  }

  /**
   * Whether an aggregated column is the same beside other rows as among its own: no step left out a
   * group it has a value for, and it has none where a group is missing. A full join leaves out
   * nothing, and has told already what was.
   */
  private isWhole(id: string, name: string): boolean {
    const key = `${id} ${name}`;
    const known = this.whole.get(key);
    if (known !== undefined) return known;
    const answer = this.checkWhole(id, name);
    this.whole.set(key, answer);
    return answer;
  }

  private checkWhole(id: string, name: string): boolean {
    if (!this.shared.isAggregated(id)) return true;
    const { node, alias_of, join } = this.shared.at(id);
    if (alias_of) return this.isWhole(alias_of, name);
    switch (node.op) {
      case "aggregate":
      case "survey_summarize":
        return true;
      case "select": {
        const item = node.columns.find((x) => (x.as ?? x.column) === name);
        return this.isWhole(node.input, item?.column ?? name);
      }
      case "derive": {
        const expr = own(node.columns, name)?.expr;
        if (!expr) return this.isWhole(node.input, name);
        return needsValue(expr) && exprColumns(expr).every((x) => this.isWhole(node.input, x));
      }
      case "window":
        // A window says itself which rows it goes over.
        return !!own(node.functions, name) || this.isWhole(node.input, name);
      case "sort_limit":
        return node.limit === undefined && this.isWhole(node.input, name);
      case "union":
        return node.inputs.every((input) => this.isWhole(input, name));
      case "join": {
        if (node.horizon_guard?.policy === "exclude_immature") return false;
        if (node.join_type === "full") return true;
        const brought = join?.right_columns.some((x) => x.to === name);
        return node.join_type === "left" && !brought && this.isWhole(node.left, name);
      }
      default:
        return false;
    }
  }

  /** The keys that lead a row to the record of its own subject. */
  private subjects(c: CheckedNode, node: AttachSurvivalNode): [Term, Term][] {
    const key = entityKey(c.scan!.source) ?? node.entity_col;
    const keys = [{ left: node.entity_col, right: key }, ...(node.extra_on ?? [])];
    return keys.map(({ left, right }) => [
      this.term(node.input, left),
      this.sourceColumn(c, right),
    ]);
  }

  private pairs(node: JoinNode, on: readonly JoinKeyPair[]): [Term, Term][] {
    return on.map(({ left, right }) => [this.term(node.left, left), this.term(node.right, right)]);
  }

  // What aggregates and calls compute.

  private measure(
    c: CheckedNode,
    node: AggregateNode | SurveySummarizeNode,
    m: MeasureSpec,
    name: string,
  ): Term {
    if (m.op !== "safe_ratio") return this.figure(c, node, m, name);
    return ratioTerm(
      this.measure(c, node, m.numerator, `${name}.numerator`),
      this.measure(c, node, m.denominator, `${name}.denominator`),
    );
  }

  private figure(
    c: CheckedNode,
    node: AggregateNode | SurveySummarizeNode,
    m: LeafMeasure,
    name: string,
  ): Term {
    const key = `${this.idOf(c)}.${name}`;
    const known = this.figures.get(key);
    if (known) return { t: "figure", key, fp: known.fp };
    const survey = node.op === "survey_summarize";
    const column = (x: string) => (survey ? this.answer(c, node, x) : this.term(node.input, x));
    const writer = survey ? this.answers(c, node) : this.writer(node.input);
    const rows = survey ? this.surveyed(c, node) : this.rows(node.input);
    const of = m.column ? column(m.column) : undefined;
    const of_b = m.op === "corr" ? column(m.column_b) : undefined;
    const where = m.where && writer.expr(m.where);
    const quantile = m.op === "quantile" ? m.quantile : undefined;
    const grouping = this.grouping(c, node, column);
    const source = measureValueColumn(m);
    const inherited = source
      ? survey
        ? own(node.answer_derive ?? {}, source)
        : own(c.input_types[0]!.columns, source)
      : undefined;
    const value_unit = m.value_unit ?? inherited?.value_unit;
    const figure: Figure = {
      fp: fingerprint([
        "figure",
        m.op,
        [of?.fp, of_b?.fp, quantile, where?.fp],
        rows.fp,
        grouping.fp,
        ...(value_unit ? [rawUnit(value_unit)] : []),
      ]),
      site: this.site(c, m.title ?? ""),
      fn: m.op,
      ...(value_unit && { value_unit }),
      ...(of && { of }),
      ...(of_b && { of_b }),
      ...(quantile !== undefined && { quantile }),
      ...(where && { where }),
      rows: rows.id,
      by: this.named(c, node.group_by),
      ...(!node.group_by.length && this.grouped && { overall: true as const }),
    };
    this.groupings.set(figure, grouping);
    this.figures.set(key, figure);
    return { t: "figure", key, fp: figure.fp };
  }

  private grouping(
    { linked }: CheckedNode,
    node: AggregateNode | SurveySummarizeNode,
    column: (name: string) => Term,
  ): Grouping {
    const open =
      this.shared.g.phase === "definition" && "with_group_by" in linked && !!linked.with_group_by;
    const written = open ? linked.group_by : node.group_by;
    const by = node.group_by.map(column);
    const filled = node.group_by.filter((name) => !written.includes(name)).map(column);
    const computed = filled.filter((t) => t.t !== "column");

    return {
      fp: fingerprint([unorderedFps(written.map(column)), open, unorderedFps(computed)]),
      written: canonical([open, written.toSorted()]),
      by,
    };
  }

  private named(c: CheckedNode, columns: readonly string[]): NamedColumn[] {
    return columns.map((column) => {
      const title = own(c.type.columns, column)?.title;
      if (title && title !== column) return { column, title };
      const term = this.term(c.node.id, column);
      return { column, title: termText(term, { labels: this.names() }) };
    });
  }

  private use(c: CheckedNode, output: string, callee: CalledUnit, name: string): Term {
    const key = `${this.idOf(c)}.${name}`;
    const known = this.uses.get(key);
    if (known) return { t: "use", key, fp: known.reading.measures[0]!.formula.fp };
    const { unit_id, version, title, description, status } = callee;
    const reader =
      this.callees.get(c.node.id) ??
      new DefinitionReader(this.shared, this.shared.at(output), this.depth + 1);
    this.callees.set(c.node.id, reader);
    const column = own(c.type.columns, name)!;
    const measure_title = outputTitle(name, column, callee);
    const { quantity, value_unit } = column;
    const reading = reader.definition([{ key: name, title: measure_title, quantity, value_unit }]);
    this.called.set(key, { unit_id, output, measure: name });
    this.callNodeId.set(key, c.node.id);
    const by = dimensionsOf(c);
    this.uses.set(key, {
      key,
      unit_id,
      version,
      title,
      ...(description && callee.primary_measure === name && { description }),
      status,
      measure_key: name,
      measure_title,
      ...(callee.group_by !== undefined && { grouping: metricGrouping(this.shared.g, callee) }),
      bound_args: boundArguments(this.shared.g, callee),
      by: this.named(
        c,
        by.map((d) => d.column),
      ),
      ...(!by.length && this.grouped && { overall: true as const }),
      site: this.site(c),
      reading,
    });
    return { t: "use", key, fp: reading.measures[0]!.formula.fp };
  }

  // Which rows a step leaves.

  /** Rows leaving node `id`. A step that leaves the rows alone shares its input's. */
  rows(id: string): Rows {
    const known = this.built.get(id);
    if (known) return known;
    const rows = this.build(this.shared.at(id));
    this.built.set(id, rows);
    this.rowsById.set(rows.id, rows);
    return rows;
  }

  private build(c: CheckedNode): Rows {
    const { node, alias_of, callee } = c;
    if (alias_of) {
      const rows = this.rows(alias_of);
      const hasMeasure = Object.values(c.type.columns).some((col) => col.role === "measure");
      if (!this.shared.isAggregated(alias_of) || c.type.layer !== "cohort" || !hasMeasure)
        return rows;
      const by = this.named(
        c,
        dimensionsOf(c).map((d) => d.column),
      );
      const step = this.step(c, { r: "group", by }, rows.fp);
      this.called.set(step, { unit_id: callee!.unit_id, output: alias_of, measure: "" });
      this.groupCalls.set(step, { node: c, output: alias_of, callee: callee! });
      return { id: this.idOf(c), fp: rows.fp, steps: [step], ...orgOf(c) };
    }
    switch (node.op) {
      case "scan":
        return this.start(c, this.idOf(c), [this.reading(c, node.time, "read")]);
      case "survey_summarize": {
        const of = this.surveyed(c, node);
        return this.group(c, node, of, (name) => this.answer(c, node, name));
      }
      case "aggregate":
        return this.group(c, node, this.rows(node.input), (name) => this.term(node.input, name));
      case "union": {
        const inputs = node.inputs.map((input) => this.rows(input));
        const content = [node.mode, inputs.map((r) => r.fp).toSorted()];
        const rows = inputs.map((r) => r.id);
        return this.start(c, this.idOf(c), [
          this.step(c, { r: "union", mode: node.mode, rows }, content),
        ]);
      }
      case "filter": {
        const where = this.writer(node.input).expr(node.predicate);
        return this.extend(c, node.input, [this.step(c, { r: "filter", where }, where.fp)]);
      }
      case "dedupe": {
        const by = node.partition_by.map((column) => this.term(node.input, column));
        const order = this.ordered(node.input, node.order_by);
        const content = [unorderedFps(by), orderContent(order), node.keep];
        return this.extend(c, node.input, [
          this.step(c, { r: "dedupe", by, order, keep: node.keep }, content),
        ]);
      }
      case "sort_limit": {
        const { limit } = node;
        if (limit === undefined) return this.rows(node.input);
        const order = this.ordered(node.input, node.order_by);
        return this.extend(c, node.input, [
          this.step(c, { r: "limit", limit, order }, [limit, orderContent(order)]),
        ]);
      }
      case "window": {
        const columns = Object.keys(node.functions).map((column) => ({
          title: this.named(c, [column])[0]!.title,
          term: this.term(node.id, column),
        }));
        const content = unorderedFps(columns.map((x) => x.term));
        const from = this.rows(node.input);
        const step = this.step(c, { r: "window", columns }, content);
        return { ...from, id: this.idOf(c), steps: [...from.steps, step] };
      }
      case "attach_survival":
        return this.extend(c, node.input, [
          this.reading(c, node.time, "survival", this.subjects(c, node)),
          ...this.horizon(c, node.horizon_guard, node.input),
        ]);
      case "join":
        return this.extend(c, node.left, [
          this.match(c, node),
          ...this.horizon(c, node.horizon_guard, node.left),
        ]);
      case "call":
        throw new Error("A call is read through its callee");
      default:
        return this.rows(node.input);
    }
  }

  private step(c: CheckedNode, content: StepContent, says: unknown): RowStep {
    return { ...content, fp: fingerprint([content.r, says]), site: this.site(c) } as RowStep;
  }

  private start(c: CheckedNode, id: string, steps: RowStep[]): Rows {
    return { id, fp: fingerprint(steps.map((s) => s.fp)), steps, ...orgOf(c) };
  }

  private extend(c: CheckedNode, input: string, added: RowStep[]): Rows {
    const from = this.rows(input);
    return {
      id: this.idOf(c),
      fp: fingerprint([from.fp, added.map((s) => s.fp)]),
      steps: [...from.steps, ...added],
      ...orgOf(c),
    };
  }

  private group(
    c: CheckedNode,
    node: AggregateNode | SurveySummarizeNode,
    of: Rows,
    column: (name: string) => Term,
  ): Rows {
    const by = this.named(c, node.group_by);
    const grouping = this.grouping(c, node, column);
    const step = this.step(c, { r: "group", by, of: of.id }, [grouping.fp, of.fp]);
    this.groupings.set(step, grouping);
    return this.start(c, this.idOf(c), [step]);
  }

  /** The answers a survey sums up, which exist nowhere outside its step. */
  private surveyed(c: CheckedNode, node: SurveySummarizeNode): Rows {
    const id = `${this.idOf(c)}.answers`;
    const known = this.rowsById.get(id);
    if (known) return known;
    const where = node.where && this.answers(c, node).expr(node.where);
    const rows = this.start(c, id, [
      this.reading(c, node.time, "read"),
      ...(where ? [this.step(c, { r: "filter", where }, where.fp)] : []),
      this.step(c, { r: "anonymous_survey" }, null),
    ]);
    this.rowsById.set(id, rows);
    return rows;
  }

  private reading(c: CheckedNode, time: TimeBinding, r: "read"): RowStep;
  private reading(c: CheckedNode, time: TimeBinding, r: "survival", on: [Term, Term][]): RowStep;
  private reading(
    c: CheckedNode,
    time: TimeBinding,
    r: "read" | "survival",
    on: [Term, Term][] = [],
  ): RowStep {
    const { source } = c.scan!;
    const scope = this.scope(c, source);
    const read = {
      source: source.id,
      time: formatTimeBinding(time),
      time_label: timeLabel(time, (name) => this.paramText(name), source.time_grain),
      ...(scope && { scope }),
    };
    const content = this.read(c, time);
    const step =
      r === "read"
        ? this.step(c, { r, source_title: source.title, ...read }, content)
        : this.step(c, { r, target_title: source.title, on, ...read }, [content, pairsContent(on)]);
    this.readBy.set(step.fp, content);
    return step;
  }

  private scope(c: CheckedNode, { default_predicate }: SourceSpec): Term | undefined {
    if (!default_predicate) return undefined;
    return new TermWriter(
      (name) => this.sourceColumn(c, name),
      (name) => this.param(name),
    ).expr(default_predicate);
  }

  private paramText(name: string): string {
    const { g } = this.shared;
    const def = g.param_defs.find((p) => p.name === name);
    const value = own(g.params, name);
    if (value === undefined) return `〈${def?.title ?? name}〉`;
    return def?.type === "year" ? `${String(value)} 年` : String(value);
  }

  private horizon(c: CheckedNode, guard: HorizonGuard | undefined, input: string): RowStep[] {
    if (!guard) return [];
    const { amount, unit, policy } = guard;
    const anchor = this.term(input, guard.anchor_col);
    const content = [anchor.fp, amount, unit, policy];
    return [this.step(c, { r: "horizon", anchor, amount, unit, policy }, content)];
  }

  private match(c: CheckedNode, node: JoinNode): RowStep {
    const target = this.rows(node.right);
    const on = this.pairs(node, node.on);
    const written = "on" in c.linked ? c.linked.on : [];
    const open =
      this.shared.g.phase === "definition" && "on_group_by" in c.linked && !!c.linked.on_group_by;
    const keys = [open, pairsContent(open ? this.pairs(node, written) : on)];
    const keep = KEEPS[node.join_type];
    const { org_attribution } = node;
    const { org_context } = c.type;
    const left_title = this.shared.isAggregated(node.left) ? this.titleOf(node.left) : undefined;
    const step = this.step(
      c,
      {
        r: "match",
        keep,
        with: target.id,
        ...(left_title && { left_title }),
        target_title: this.titleOf(node.right),
        on,
        ...(org_attribution && org_context && { org_context }),
      },
      [keep, keys, target.fp, org_attribution],
    );
    this.matchSides.set(step, { left: node.left, right: node.right });
    return step;
  }

  /** Step id of the single cohort call or aggregate that produces the rows leaving `id`. */
  private leafStepOf(id: string): { kind: "call" | "aggregate"; step: string } | undefined {
    const { alias_of, callee, node, scan, type } = this.shared.at(id);
    if (alias_of && callee && type.layer === "cohort")
      return { kind: "call", step: this.idOf(this.shared.at(id)) };
    if (node.op === "aggregate" || node.op === "survey_summarize")
      return { kind: "aggregate", step: this.idOf(this.shared.at(id)) };
    if (scan && node.op !== "attach_survival") return undefined;
    if (node.op === "union" || (node.op === "join" && node.join_type === "full")) return undefined;
    const next = alias_of ?? rowInputs(node)[0];
    return next ? this.leafStepOf(next) : undefined;
  }

  private titlesOf(id: string): string[] {
    const known = this.titles.get(id);
    if (known) return known;
    const { alias_of, callee, node, scan, type } = this.shared.at(id);
    let result: string[];
    if (alias_of && callee && type.layer === "cohort") result = [callee.title];
    else if (scan && node.op !== "attach_survival") result = [scan.source.title];
    else {
      const inputs = alias_of
        ? [alias_of]
        : node.op === "union"
          ? node.inputs
          : node.op === "join" && node.join_type === "full"
            ? [node.left, node.right]
            : [];
      const from = inputs.length ? inputs : rowInputs(node).slice(0, 1);
      result = [...new Set(from.flatMap((input) => this.titlesOf(input)))];
    }
    this.titles.set(id, result);
    return result;
  }

  /** What the rows leaving node `id` are called: the metric they are of, or the sources read. */
  private titleOf(id: string): string {
    return this.titlesOf(id).join("、");
  }

  // The definition itself: the measures asked for and all they refer to.

  definition(measures: readonly Omit<MeasureDef, "formula">[]): Definition {
    const { output } = this;
    const { id } = output.node;
    const figures: Definition["figures"] = {};
    const uses: Definition["uses"] = {};
    const rows: Definition["rows"] = {};
    const met = new Set<Term>();
    /** `home`: the rows that hold the fields met; those of the output where no rows are at hand. */
    const keep = (term: Term, home: string) => {
      if (term.t === "use") uses[term.key] = this.uses.get(term.key)!;
      if (term.t === "field") {
        const field = this.fields.get(term.key)!;
        keepRows(home);
        const held = rows[home]!;
        if (held.fields && Object.hasOwn(held.fields, term.key)) return;
        keep(field.term, home);
        rows[home] = { ...rows[home]!, fields: { ...rows[home]!.fields, [term.key]: field } };
      }
      if (term.t === "figure" && !Object.hasOwn(figures, term.key)) {
        const figure = this.figures.get(term.key)!;
        const { by } = this.groupings.get(figure)!;
        figures[term.key] = figure;
        keepRows(figure.rows);
        for (const part of [figure.of, figure.of_b, figure.where, ...by])
          if (part) keep(part, figure.rows);
      }
      const hidden = this.elidedTerms.get(term);
      if (hidden && !met.has(hidden)) keep(hidden, home);
      if (termChildren(term).length && !met.has(term)) {
        met.add(term);
        for (const child of termChildren(term)) keep(child, home);
      }
    };
    const keepSteps = (steps: readonly RowStep[], home: string) => {
      for (const step of steps) {
        for (const other of referredRows(step)) keepRows(other);
        for (const term of stepTerms(step)) keep(term, home);
      }
    };
    const keepRows = (rowsId: string) => {
      if (Object.hasOwn(rows, rowsId)) return;
      const held = this.rowsById.get(rowsId)!;
      rows[rowsId] = held;
      keepSteps(held.steps, rowsId);
    };

    const from = this.rows(id);
    const formulas = measures.map(
      ({ key, title, quantity, value_unit }): MeasureDef => ({
        key,
        title,
        ...(quantity && { quantity }),
        ...(value_unit && { value_unit }),
        formula: this.term(id, key),
      }),
    );
    for (const { formula } of formulas) keep(formula, from.id);
    const siteOf = (site: Site) => [...(site.via ?? []), site.step].join(".");
    const hasUseForStep = (stepId: string) =>
      Object.values(uses).some((u) => siteOf(u.site) === stepId);
    const aggregated = this.shared.isAggregated(id);
    const leadGroup = aggregated && from.steps[0]?.r === "group" ? from.steps[0] : undefined;
    const leadCall = leadGroup && this.groupCalls.get(leadGroup);
    const leadCovered =
      !leadGroup ||
      (leadGroup.of
        ? Object.hasOwn(rows, leadGroup.of)
        : from.steps.length > 1 || !leadCall || hasUseForStep(this.idOf(leadCall.node)));
    const result = !aggregated ? [] : leadGroup && leadCovered ? from.steps.slice(1) : from.steps;
    if (!aggregated || !formulas.length) keepRows(from.id);
    keepSteps(result, from.id);

    // Every kept cohort call stub (`group` without `of`), including an unmeasured left-hand cohort
    // driving a join in `result`, must retain a `MetricUse` in `uses`.
    const keptSteps = [
      ...(leadGroup && this.groupCalls.has(leadGroup) ? [leadGroup] : []),
      ...result,
      ...Object.values(rows).flatMap((r) => r.steps),
    ];
    for (const step of keptSteps) {
      const call = this.groupCalls.get(step);
      if (!call) continue;
      const stepId = this.idOf(call.node);
      if (hasUseForStep(stepId)) continue;
      const existing = [...this.uses.entries()].find(([, u]) => siteOf(u.site) === stepId);
      if (existing) {
        uses[existing[0]] = existing[1];
        continue;
      }
      const primary =
        call.callee.primary_measure ??
        Object.entries(call.node.type.columns).find(([, col]) => col.role === "measure")?.[0];
      if (!primary) continue;
      const term = this.use(call.node, call.output, call.callee, primary);
      if (term.t === "use") uses[term.key] = this.uses.get(term.key)!;
    }

    // Resolve unique leaf references onto kept `match` and stub `group` steps without mutating caches.
    const uniqueKey = (entries: readonly [string, { site: Site }][]) => {
      const byStep = new Map<string, string[]>();
      for (const [key, { site }] of entries) {
        const at = siteOf(site);
        const list = byStep.get(at) ?? [];
        list.push(key);
        byStep.set(at, list);
      }
      return (stepId: string) => {
        const list = byStep.get(stepId);
        return list?.length === 1 ? list[0] : undefined;
      };
    };
    const useKeyAt = uniqueKey(Object.entries(uses));
    const figureKeyAt = uniqueKey(Object.entries(figures));
    const refOf = (nodeId: string): string | undefined => {
      const leaf = this.leafStepOf(nodeId);
      if (!leaf) return undefined;
      return leaf.kind === "call" ? useKeyAt(leaf.step) : figureKeyAt(leaf.step);
    };
    const annotate = (step: RowStep): RowStep => {
      if (step.r === "group") {
        const call = this.groupCalls.get(step);
        const use = call && useKeyAt(this.idOf(call.node));
        return use ? { ...step, use } : step;
      }
      if (step.r === "match") {
        const sides = this.matchSides.get(step);
        if (!sides) return step;
        const left_ref = step.left_title ? refOf(sides.left) : undefined;
        const target_ref = refOf(sides.right);
        return left_ref || target_ref
          ? { ...step, ...(left_ref && { left_ref }), ...(target_ref && { target_ref }) }
          : step;
      }
      return step;
    };
    const annotatedRows = Object.fromEntries(
      Object.entries(rows).map(([rowId, row]) => [
        rowId,
        { ...row, steps: row.steps.map(annotate) },
      ]),
    );
    const annotatedResult = result.map(annotate);

    const draft: Definition = {
      fp: this.shared.digests.get(id)!,
      measures: formulas,
      figures,
      uses,
      rows: annotatedRows,
      result: annotatedResult,
      ...orgOf(output),
    };
    const allRowTerms = [
      ...annotatedResult.flatMap(stepTerms),
      ...Object.values(annotatedRows).flatMap((r) => [
        ...r.steps.flatMap(stepTerms),
        ...Object.values(r.fields ?? {}).map((f) => f.term),
      ]),
      ...Object.values(figures).flatMap((f) =>
        [f.of, f.of_b, f.where].filter((t): t is Term => t !== undefined),
      ),
    ];
    const plainUsesOf = (formula: Term): string[] => {
      const candidates = new Set<string>();
      const rejected = new Set<string>();
      const fpsByIdentity = new Map<string, Set<string>>();
      const visited = new Set<Term>();
      const recordFp = (key: string, fp: string) => {
        const idOfKey = identityOf(draft, key);
        if (!idOfKey) return;
        const set = fpsByIdentity.get(idOfKey) ?? new Set<string>();
        set.add(fp);
        fpsByIdentity.set(idOfKey, set);
      };
      const visit = (term: Term) => {
        if (visited.has(term)) return;
        visited.add(term);
        const hidden = this.elidedTerms.get(term);
        if (hidden) visit(hidden);
        if (term.t === "op" && term.op === "matched") {
          const inner = term.args[0];
          if (inner?.t === "use") {
            if (this.plainMatched.has(term)) candidates.add(inner.key);
            else rejected.add(inner.key);
            recordFp(inner.key, term.fp);
            for (const extra of term.args.slice(1)) visit(extra);
            return;
          }
        }
        if (term.t === "use" || term.t === "figure" || term.t === "field") {
          recordFp(term.key, term.fp);
        }
        for (const child of termChildren(term)) visit(child);
      };
      visit(formula);
      for (const term of allRowTerms) visit(term);
      return [...candidates]
        .filter((key) => {
          if (rejected.has(key)) return false;
          const idOfKey = identityOf(draft, key);
          return !idOfKey || (fpsByIdentity.get(idOfKey)?.size ?? 0) <= 1;
        })
        .toSorted();
    };
    const decoratedMeasures = formulas.map((measure): MeasureDef => {
      const plain_uses = plainUsesOf(measure.formula);
      return plain_uses.length ? { ...measure, plain_uses } : measure;
    });
    return sharing({ ...draft, measures: decoratedMeasures });
  }
}

const orgOf = ({ type }: CheckedNode): { org_context?: string } =>
  type.org_context ? { org_context: type.org_context } : {};

/** Whether an expression is empty as soon as every column it reads is. */
function needsValue(e: Expr): boolean {
  switch (e.kind) {
    case "col":
      return true;
    case "binary":
      return e.op !== "and" && e.op !== "or" && (needsValue(e.left) || needsValue(e.right));
    case "unary":
      return e.op === "not" && needsValue(e.arg);
    case "coalesce":
      return e.args.every(needsValue);
    case "date_diff":
      return needsValue(e.from) || needsValue(e.to);
    case "date_trunc":
    case "extract":
    case "in_set":
    case "contains":
      return needsValue(e.arg);
    default:
      return false;
  }
}

const orderContent = (order: readonly OrderTerm[]) =>
  order.map(({ term, direction }) => [term.fp, direction]);
const pairsContent = (pairs: readonly [Term, Term][]) =>
  pairs.map(([left, right]) => `${left.fp}=${right.fp}`).toSorted();
/** The keys of a join that lead a row to another value than its own; none lead a group to itself. */
const moved = (pairs: readonly [Term, Term][]) =>
  pairs.filter(([left, right]) => left.fp !== right.fp);

/** Names an organization attribution that everything shares once, on the definition itself. */
function sharing(definition: Definition): Definition {
  const all = Object.values(definition.rows);
  const contexts = new Set([definition, ...all].flatMap((part) => part.org_context ?? []));
  const org_context =
    definition.org_context ?? (contexts.size === 1 ? [...contexts][0] : undefined);
  if (!org_context) return definition;
  const rows = all.map((r): [string, Rows] => {
    if (r.org_context !== org_context) return [r.id, r];
    const { org_context: _, ...rest } = r;
    return [r.id, rest];
  });
  return { ...definition, rows: Object.fromEntries(rows), org_context };
}

const measuresOf = (g: Graph, keys?: readonly string[]) =>
  g.output_columns.filter((c) => c.role === "measure" && (!keys || keys.includes(c.key)));

/** What a checked unit computes, measure by measure; `keys` narrows it to some of its measures. */
export const buildDefinition = (g: Graph, keys?: readonly string[]): Definition =>
  readerOf(g).definition(measuresOf(g, keys));

/** A reader of the whole unit, for whoever needs more than its definition says. */
export const readerOf = (g: Graph): DefinitionReader =>
  new DefinitionReader(new Shared(g), g.output, 0);

/** One metric of a view, as the view calls it. */
export interface ViewMetricPart {
  /** Names the call among those of the view: the first column it yields. */
  id: string;
  ref: ViewMetricRef;
  /** The metric as it is registered. */
  unit: AnalysisUnit;
  /** Its own check, under the arguments of the call. */
  checked: CheckedGraph;
  /** The columns it yields: `key` in the view, `from` in the metric itself. */
  measures: { key: string; from: string }[];
}

/**
 * The definition of a view: each measure is a use of the metric it comes from, kept under the
 * column's own key and read as that metric reads by itself.
 */
export function buildViewDefinition(parts: readonly ViewMetricPart[]): Definition {
  const uses = parts.flatMap(({ id, ref, checked, measures }) => {
    const { unit, output } = checked;
    const reader = readerOf(checked);
    const bound_args = boundArguments(checked);
    const allMeasures = measuresOf(checked);
    const primary =
      unit.primary_measure ?? (allMeasures.length === 1 ? allMeasures[0]!.key : undefined);
    const summary = unit.description?.trim();
    return measures.map(({ key, from }): MetricUse => {
      const reading = reader.definition(measuresOf(checked, [from]));
      return {
        key,
        unit_id: unit.id,
        version: unit.version,
        ...(ref.local && { local: true as const }),
        title: unit.title,
        ...(summary && summary !== unit.title && from === primary && { description: summary }),
        status: unit.status,
        measure_key: from,
        measure_title: reading.measures[0]!.title,
        bound_args,
        ...(checked.supports_group_by && { grouping: metricGrouping(checked) }),
        by: dimensionsOf(output),
        site: { step: id },
        reading,
      };
    });
  });
  const titles = columnTitles(uses);
  const measures = uses.map(({ key, reading }, i): MeasureDef => {
    const { quantity, value_unit, formula } = reading.measures[0]!;
    return {
      key,
      title: titles[i]!,
      ...(quantity && { quantity }),
      ...(value_unit && { value_unit }),
      formula: { t: "use", key, fp: formula.fp },
    };
  });
  const contexts = [...new Set(parts.map(({ checked }) => checked.output.type.org_context))];
  return {
    fp: fingerprint([
      "view",
      measures
        .map(({ formula, value_unit }) =>
          value_unit ? fingerprint([formula.fp, rawUnit(value_unit)]) : formula.fp,
        )
        .toSorted(),
    ]),
    measures,
    figures: {},
    uses: Object.fromEntries(uses.map((use) => [use.key, use])),
    rows: {},
    result: [],
    ...(contexts.length === 1 && contexts[0] && { org_context: contexts[0] }),
  };
}
