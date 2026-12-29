// How one unit departs from another, on two levels. What is computed is compared over the two
// definitions: from each measure down, equal `fp` ends the search, so only the places that really
// differ are reported. How it is written is compared step by step, each step whole.

import type {
  Affected,
  ChangedPart,
  DefinitionChange,
  DefinitionDiff,
  Equivalence,
  MetadataChange,
  ParamChange,
  PinChange,
  StepChange,
} from "../protocol/diff.ts";
import type { CanonicalHybridStep } from "../protocol/hybrid_shape.ts";
import {
  resolveLeafLabels,
  stepRefs,
  stepTerms,
  termChildren,
  type Definition,
  type Figure,
  type MetricUse,
  type Rows,
  type RowStep,
  type Site,
  type Term,
} from "../protocol/reading.ts";
import { canonical, sameValueUnit } from "../protocol/schema_primitives.ts";
import type { DefinedGraph, DefinitionInput } from "./check_context.ts";
import { readerOf, type DefinitionReader } from "./definition.ts";
import { unitIdentity } from "./digest.ts";
import { formatHybridStep } from "./hybrid.ts";
import { nodeInputs, renameNodeRefs, type AnalysisUnit, type UnitResolver } from "./ir.ts";
import { pinUnitCalls } from "./lifecycle.ts";
import { expandCalls, linkCalls, type ExpandedNode } from "./linker.ts";
import { conditionsOf } from "./terms.ts";
import { checkDefinition } from "./type_checker.ts";

type Side = DefinitionReader;
type Pair<T> = [T | undefined, T | undefined];

/** The items of two lists that have no equal, in order, once the longest common run is taken out. */
function unmatched<T extends { fp: string }>(a: readonly T[], b: readonly T[]): [T[], T[]] {
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i]![j] =
        a[i]!.fp === b[j]!.fp
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const [left, right]: [T[], T[]] = [[], []];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i]!.fp === b[j]!.fp) [i, j] = [i + 1, j + 1];
    else if (j >= b.length || (i < a.length && lengths[i + 1]![j]! >= lengths[i]![j + 1]!))
      left.push(a[i++]!);
    else right.push(b[j++]!);
  }
  return [left, right];
}

/** Pairs what is left of two lists by the first of `tests` that holds; the rest stands alone. */
function pairUp<T>(
  a: readonly T[],
  b: readonly T[],
  tests: ((x: T, y: T) => boolean)[],
): Pair<T>[] {
  const partner = new Map<T, T>();
  const free = new Set(b);
  for (const test of tests)
    for (const x of a) {
      if (partner.has(x)) continue;
      const y = [...free].find((candidate) => test(x, candidate));
      if (y === undefined) continue;
      partner.set(x, y);
      free.delete(y);
    }
  return [
    ...a.map((x): Pair<T> => [x, partner.get(x)]),
    ...[...free].map((y): Pair<T> => [undefined, y]),
  ];
}

/** What a step says apart from its terms and from the rows it refers to. */
const shapeOf = (step: RowStep) =>
  JSON.stringify(step, (key, value: unknown) => {
    if (
      [
        "fp",
        "site",
        "with",
        "left_title",
        "target_title",
        "left_ref",
        "target_ref",
        "use",
      ].includes(key)
    )
      return undefined;
    return typeof value === "object" && value !== null && "t" in value ? null : value;
  });

/** What a condition is about: its first operand. */
const subjectOf = (t: Term): Term => (t.t === "op" ? (t.args[0] ?? t) : t);

/**
 * Whether two lists hold the same terms in another order. Figures are the same by key here: two that
 * stay in place and trade their conditions have each changed.
 */
function reordered(a: readonly Term[], b: readonly Term[]): boolean {
  const [left, right] = [a, b].map((terms) => terms.map(canonical));
  return (
    !!left!.length &&
    left!.some((x, i) => x !== right![i]) &&
    canonical(left!.toSorted()) === canonical(right!.toSorted())
  );
}

const opOf = (t: Term) => (t.t === "op" ? t.op : undefined);
const isValue = ({ t }: Term) => t === "literal" || t === "param";
/** The parts a term is compared by; which rows a join finds is a matter of the join. */
const partsOf = (t: Term): Term[] =>
  t.t === "op" && t.op === "matched" ? t.args.slice(0, 1) : termChildren(t);

const stepKey = (step: RowStep) =>
  `${step.r} ${step.fp} ${[...(step.site.via ?? []), step.site.step].join(".")}`;

function stepMap(def: Definition): Map<string, RowStep> {
  const map = new Map<string, RowStep>();
  const qualify = (via: readonly string[], key: string | undefined) =>
    key && via.length ? `${via.join(".")}.${key}` : key;
  const collect = (d: Definition, via: readonly string[]) => {
    const put = (s: RowStep) => {
      const fullVia = [...via, ...(s.site.via ?? [])];
      const key = `${s.r} ${s.fp} ${[...fullVia, s.site.step].join(".")}`;
      if (map.has(key)) return;
      if (s.r === "match" && (s.left_ref || s.target_ref)) {
        const left_ref = qualify(via, s.left_ref);
        const target_ref = qualify(via, s.target_ref);
        map.set(key, {
          ...s,
          ...(left_ref && { left_ref }),
          ...(target_ref && { target_ref }),
        });
      } else if (s.r === "group" && s.use) {
        map.set(key, { ...s, use: qualify(via, s.use) });
      } else {
        map.set(key, s);
      }
    };
    for (const s of d.result) put(s);
    for (const r of Object.values(d.rows)) for (const s of r.steps) put(s);
    for (const u of Object.values(d.uses))
      collect(u.reading, [...via, ...(u.site.via ?? []), u.site.step]);
  };
  collect(def, []);
  return map;
}

const withRefs = (step: RowStep, annotated: RowStep | undefined): RowStep => {
  if (!annotated) return step;
  if (step.r === "match" && annotated.r === "match") {
    return annotated.left_ref || annotated.target_ref
      ? {
          ...step,
          ...(annotated.left_ref && { left_ref: annotated.left_ref }),
          ...(annotated.target_ref && { target_ref: annotated.target_ref }),
        }
      : step;
  }
  if (step.r === "group" && annotated.r === "group" && annotated.use) {
    return { ...step, use: annotated.use };
  }
  return step;
};

class Comparison {
  private readonly found = new Map<string, DefinitionChange>();
  /** Reads that took the place of another, as pairs of `readBy`. */
  private readonly replaced = new Set<string>();
  private readonly comparedRows = new Set<string>();
  private readonly baseSteps: Map<string, RowStep>;
  private readonly headSteps: Map<string, RowStep>;

  constructor(
    private readonly base: Side,
    private readonly head: Side,
    before: Definition,
    after: Definition,
  ) {
    this.baseSteps = stepMap(before);
    this.headSteps = stepMap(after);
  }

  get changes(): DefinitionChange[] {
    return [...this.found.values()];
  }

  private report(change: ChangedPart, reach: readonly Affected[], site?: Site) {
    const step = site && { step: site.step, ...(site.via && { via: site.via }) };
    const key = canonical([change, step]);
    const known = this.found.get(key);
    const affects = [...(known?.affects ?? [])];
    for (const a of reach)
      if (!affects.some((x) => x.measure === a.measure && x.figure === a.figure)) affects.push(a);
    this.found.set(key, { ...change, ...(site && { step: site }), affects });
  }

  /** The same measure on both sides. */
  measure(before: Definition["measures"][number], after: Definition["measures"][number]) {
    const reach = [{ measure: after.key, name_kept: before.title === after.title }];
    this.units(before, after, reach);
    const [from, to] = [this.base, this.head].map((side) => side.rows(side.output.node.id));
    this.rows(from!, to!, reach, "result");
    this.terms(before.formula, after.formula, reach);
  }

  private units(
    before: Pick<Figure, "value_unit">,
    after: Pick<Figure, "value_unit">,
    reach: Affected[],
  ) {
    if (!sameValueUnit(before.value_unit, after.value_unit))
      this.report({ part: "value_unit", ...sides(before.value_unit, after.value_unit) }, reach);
  }

  /** A measure only one side has. */
  lone(before?: Definition["measures"][number], after?: Definition["measures"][number]) {
    const { key } = (after ?? before)!;
    this.report(
      {
        part: "formula",
        ...(before && { before: before.formula }),
        ...(after && { after: after.formula }),
      },
      [{ measure: key, name_kept: false }],
    );
  }

  /** Whether two terms are the same, or the same column of a read whose change is reported itself. */
  private same(a: Term, b: Term): boolean {
    if (a.fp === b.fp) return true;
    if (a.t !== "column" || b.t !== "column" || a.column !== b.column) return false;
    return this.replaced.has(`${this.base.readBy.get(a.fp)} ${this.head.readBy.get(b.fp)}`);
  }

  /** The computed columns and figures `a` and `b` differ in; none if they differ in anything else. */
  private inner(a: Term, b: Term): [Term, Term][] | undefined {
    if (this.same(a, b)) return [];
    if (a.t === "field" && b.t === "field") return [[a, b]];
    const figures = (t: Term) => t.t === "figure" || t.t === "use";
    if (figures(a) && figures(b)) return [[a, b]];
    const shape = ({ t, ...x }: Term) =>
      "op" in x
        ? x.op
        : "fn" in x &&
          canonical([x.fn, x.offset, x.frame, !!x.of, x.order.map((o) => o.direction)]);
    if (!shape(a) || shape(a) !== shape(b)) return undefined;
    return this.innerOf(partsOf(a), partsOf(b));
  }
  private innerOf(a: readonly Term[], b: readonly Term[]): [Term, Term][] | undefined {
    if (a.length !== b.length || reordered(a, b)) return undefined;
    const pairs = a.map((x, i) => this.inner(x, b[i]!));
    return pairs.some((p) => !p) ? undefined : pairs.flatMap((p) => p!);
  }

  /** Two terms in the same place: what they share is passed over, down to where they part. */
  private terms(a: Term, b: Term, reach: Affected[]): void {
    for (const [before, after] of this.parted(a, b, reach))
      this.report({ part: "formula", before, after }, reach);
  }

  /**
   * The operations `a` and `b` part in, each told apart from the others by its own words: a value
   * says nothing without the operation it is in, nor does one operation changed alike in two places
   * without the one around both. Figures and computed columns are reported on the way.
   */
  private parted(a: Term, b: Term, reach: Affected[]): [Term, Term][] {
    if (this.same(a, b)) return [];
    const opened = this.opened(a, b);
    if (opened) return this.parted(...opened, reach);
    if (a.t === "figure" && b.t === "figure") {
      this.figures(a.key, b.key, reach);
      return [];
    }
    if (a.t === "field" && b.t === "field") {
      this.fields(a.key, b.key, reach);
      return [];
    }
    const calls = a.t === "use" && b.t === "use";
    const pairs = calls ? undefined : (this.inner(a, b) ?? this.operands(a, b));
    if (pairs && !pairs.some(([x, y]) => !this.same(x, y) && (isValue(x) || isValue(y)))) {
      const found = pairs.flatMap(([x, y]) => this.parted(x, y, reach));
      if (new Set(found.map(([x, y]) => `${x.fp} ${y.fp}`)).size === found.length) return found;
    }
    this.leaves(a, b, reach);
    return [[a, b]];
  }

  /** Both terms with calls of one metric, or of what the other side writes out, opened. */
  private opened(a: Term, b: Term): [Term, Term] | undefined {
    const [use, other] = [this.useOf(this.base, a), this.useOf(this.head, b)];
    if (!use && !other) return undefined;
    const x = use ? this.base.behind(use.key) : a;
    const y = other ? this.head.behind(other.key) : b;
    if (use && other) return use.unit_id === other.unit_id ? [x, y] : undefined;
    // Beside an operation the called measure does not start with, a call reads better whole.
    const written = use ? b : a;
    return written.t !== "op" || opOf(x) === opOf(y) ? [x, y] : undefined;
  }

  /** The operands of one operation, side by side, the equal ones of an unordered one left out. */
  private operands(a: Term, b: Term): [Term, Term][] | undefined {
    if (a.t !== "op" || b.t !== "op" || a.op !== b.op) return undefined;
    const free = a.op === "+" || a.op === "*";
    const [left, right] = free ? unmatched(a.args, b.args) : [partsOf(a), partsOf(b)];
    if (left.length !== right.length || reordered(left, right)) return undefined;
    return left.map((x, i) => [x, right[i]!]);
  }

  private useOf(side: Side, t: Term) {
    return t.t === "use" ? side.uses.get(t.key) : undefined;
  }

  /** Figures that kept their name or their place within a formula that was rewritten around them. */
  private leaves(a: Term, b: Term, reach: Affected[]) {
    const figuresIn = (side: Side, t: Term): string[] => {
      if (t.t === "use") return figuresIn(side, side.behind(t.key));
      return t.t === "figure" ? [t.key] : termChildren(t).flatMap((x) => figuresIn(side, x));
    };
    const [left, right] = unmatched(
      [...new Set(figuresIn(this.base, a))].map((key) => ({ key, ...this.base.figures.get(key)! })),
      [...new Set(figuresIn(this.head, b))].map((key) => ({ key, ...this.head.figures.get(key)! })),
    );
    const named = (x: Figure, y: Figure) => !!x.site.title && x.site.title === y.site.title;
    for (const [x, y] of pairUp(left, right, [(p, q) => p.key === q.key, named]))
      if (x && y) this.figures(x.key, y.key, reach);
  }

  private figures(a: string, b: string, reach: readonly Affected[]) {
    const [before, after] = [this.base.figures.get(a)!, this.head.figures.get(b)!];
    if (before.fp === after.fp) return;
    const { title } = after.site;
    const measure = reach.filter((x) => !x.figure);
    const name_kept = title !== undefined && before.site.title === title;
    const within = [...measure, ...measure.map((x) => ({ ...x, figure: b, name_kept }))];
    this.units(before, after, within);
    this.rows(this.base.rowsById.get(before.rows)!, this.head.rowsById.get(after.rows)!, within);
    this.aggregate(before, after, within);
    this.conditions(conditionsOf(before.where), conditionsOf(after.where), within, after.site);
    this.grouping(before, after, within);
  }

  private aggregate(before: Figure, after: Figure, reach: Affected[]) {
    const parts = ({ fn, of, of_b, quantile }: Figure) => ({
      fn,
      ...(of && { of }),
      ...(of_b && { of_b }),
      ...(quantile !== undefined && { quantile }),
    });
    const operands: Pair<Term>[] = [
      [before.of, after.of],
      [before.of_b, after.of_b],
    ];
    const reads = operands.filter(([x, y]) => x || y);
    const alike = before.fn === after.fn && before.quantile === after.quantile;
    if (alike && reads.every(([x, y]) => x && y && this.descends(x, y))) {
      for (const [x, y] of reads) this.terms(x!, y!, reach);
      return;
    }
    this.report(
      { part: "aggregate", before: parts(before), after: parts(after) },
      reach,
      after.site,
    );
  }

  /** Whether the difference lies inside figures or computed columns rather than in which one is read. */
  private descends(a: Term, b: Term): boolean {
    if (this.same(a, b)) return true;
    const computed = (t: Term) => t.t !== "column" && t.t !== "param" && t.t !== "literal";
    if (a.t !== "field" || b.t !== "field") return computed(a) && computed(b);
    const column = (key: string) => key.slice(key.lastIndexOf(".") + 1);
    const title = (side: Side, key: string) => side.fields.get(key)!.title;
    return column(a.key) === column(b.key) || title(this.base, a.key) === title(this.head, b.key);
  }

  private conditions(a: Term[], b: Term[], reach: Affected[], site: Site) {
    const [left, right] = unmatched(a, b);
    const pairs = pairUp(left, right, [
      (x, y) => this.inner(x, y) !== undefined,
      (x, y) => this.same(subjectOf(x), subjectOf(y)),
      () => left.length === 1 && right.length === 1,
    ]);
    for (const [before, after] of pairs) {
      const inner = before && after && this.inner(before, after);
      if (inner) for (const [x, y] of inner) this.terms(x, y, reach);
      else
        this.report(
          { part: "condition", ...(before && { before }), ...(after && { after }) },
          reach,
          site,
        );
    }
  }

  private fields(a: string, b: string, reach: Affected[]) {
    const [before, after] = [this.base.fields.get(a)!, this.head.fields.get(b)!];
    if (before.fp === after.fp) return;
    const inner = this.inner(before.term, after.term);
    if (inner?.length) for (const [x, y] of inner) this.terms(x, y, reach);
    // A window over other rows reads the same; those rows are reported for themselves.
    else if (!inner) this.report({ part: "field", before, after }, reach, after.site);
  }

  private grouping(before: Figure | RowStep, after: Figure | RowStep, reach: Affected[]) {
    const [from, to] = [this.base.groupings.get(before), this.head.groupings.get(after)];
    if (!from || !to || from.fp === to.fp || !("by" in before) || !("by" in after)) return;
    const written = [before, after].map((x) => (x as Figure).by) as [Figure["by"], Figure["by"]];
    if (from.written !== to.written)
      this.report({ part: "grouping", before: written[0], after: written[1] }, reach, after.site);
    for (const [i, x] of from.by.entries()) {
      const y = to.by[i];
      if (from.written === to.written && y) this.terms(x, y, reach);
    }
  }

  private rows(a: Rows, b: Rows, reach: Affected[], part: "rows" | "result" = "rows") {
    if (a.fp === b.fp) return;
    const visitKey = `${a.id} ${b.id} ${part} ${reach.map((r) => `${r.measure}:${r.figure ?? ""}`).join(",")}`;
    if (this.comparedRows.has(visitKey)) return;
    this.comparedRows.add(visitKey);
    // Computed columns answer for themselves where something reads them.
    const steps = (side: Side, rows: Rows) => side.stepsOf(rows).filter((s) => s.r !== "window");
    const [left, right] = unmatched(steps(this.base, a), steps(this.head, b));
    const of = (list: RowStep[], { r }: RowStep) => list.filter((s) => s.r === r).length;
    const pairs = pairUp(left, right, [
      (x, y) => x.r === y.r && x.site.step === y.site.step,
      (x, y) => x.r === y.r && of(left, x) === 1 && of(right, y) === 1 && this.kindred(x, y),
    ]);
    for (const [before, after] of pairs) {
      if (before && after && this.within(before, after, reach)) continue;
      const shownBefore = before && withRefs(before, this.baseSteps.get(stepKey(before)));
      const shownAfter = after && withRefs(after, this.headSteps.get(stepKey(after)));
      this.report(
        {
          part,
          ...(shownBefore && { before: shownBefore }),
          ...(shownAfter && { after: shownAfter }),
        },
        reach,
        (shownAfter ?? shownBefore)!.site,
      );
    }
  }

  /** Whether two steps of one kind in different places are still about the same thing. */
  private kindred(a: RowStep, b: RowStep): boolean {
    if (a.r !== "filter" || b.r !== "filter") return true;
    const [left, right] = [a, b].map((s) => conditionsOf((s as typeof a).where).map(subjectOf));
    return left!.some((x) => right!.some((y) => this.same(x, y)));
  }

  /** Reports a step's difference by its parts, where it has any that differ on their own. */
  private within(a: RowStep, b: RowStep, reach: Affected[]): boolean {
    const target = (side: Side, id: string) => side.rowsById.get(id)!;
    if (a.r === "filter" && b.r === "filter") {
      this.conditions(conditionsOf(a.where), conditionsOf(b.where), reach, b.site);
      return true;
    }
    if (a.r === "group" && b.r === "group") {
      this.grouping(a, b, reach);
      if (a.of && b.of) this.rows(target(this.base, a.of), target(this.head, b.of), reach);
      return true;
    }
    if (
      a.r === "union" &&
      b.r === "union" &&
      a.mode === b.mode &&
      a.rows.length === b.rows.length
    ) {
      for (const [i, id] of a.rows.entries())
        this.rows(target(this.base, id), target(this.head, b.rows[i]!), reach);
      return true;
    }
    if (a.r === "match" && b.r === "match") {
      const [from, to] = [target(this.base, a.with), target(this.head, b.with)];
      const [was, is] = [this.base.metricOf(from), this.head.metricOf(to)];
      // Another metric altogether is not told by how its rows differ.
      if (was && is && was !== is) return false;
      this.rows(from, to, reach);
    }
    const [from, to] = [this.base.readBy.get(a.fp), this.head.readBy.get(b.fp)];
    if (from && to && from !== to) {
      this.replaced.add(`${from} ${to}`);
      return false;
    }
    const inner = shapeOf(a) === shapeOf(b) && this.innerOf(stepTerms(a), stepTerms(b));
    if (!inner) return false;
    for (const [x, y] of inner) this.terms(x, y, reach);
    return true;
  }
}

/** Names of whatever `changes` refer to on one side. */
function labelsOf(side: Side, terms: readonly Term[], definition: Definition) {
  const named = new Map(definition.measures.map(({ key, title }) => [key, title]));
  const mentioned = new Set<string>();
  const visit = (t: Term) => {
    if ("key" in t) mentioned.add(t.key);
    for (const child of termChildren(t)) visit(child);
  };
  for (const term of terms) visit(term);
  return (keys: readonly string[]) => {
    const wanted = [...new Set([...keys, ...mentioned])];
    const nestedUses: Record<string, MetricUse> = {};
    const nestedFigures: Record<string, Figure> = {};
    const nestedRows: Record<string, Rows> = {};
    const gather = (d: Definition, via: readonly string[]) => {
      if (via.length) {
        const prefix = `${via.join(".")}.`;
        // Only pull a callee's own leaves when a diff reference points inside that call.
        if (!wanted.some((k) => k.startsWith(prefix) && k.slice(prefix.length).includes(".")))
          return;
        for (const [k, r] of Object.entries(d.rows)) nestedRows[`${prefix}${k}`] = r;
        for (const [k, f] of Object.entries(d.figures))
          nestedFigures[`${prefix}${k}`] = { ...f, rows: `${prefix}${f.rows}` };
        for (const [k, u] of Object.entries(d.uses)) nestedUses[`${prefix}${k}`] = u;
      }
      for (const u of Object.values(d.uses))
        gather(u.reading, [...via, ...(u.site.via ?? []), u.site.step]);
    };
    gather(definition, []);
    const everything: Definition = {
      ...definition,
      figures: { ...nestedFigures, ...Object.fromEntries(side.figures) },
      uses: { ...nestedUses, ...Object.fromEntries(side.uses) },
      rows: {
        ...nestedRows,
        ...Object.fromEntries(
          [...side.rowsById].map(([id, rows], i) => [
            id,
            i ? rows : { ...rows, fields: Object.fromEntries(side.fields) },
          ]),
        ),
      },
    };
    const labels = resolveLeafLabels(undefined, everything);
    return Object.fromEntries(
      wanted.flatMap((key) => {
        const label = labels[key] ?? named.get(key);
        return label === undefined ? [] : [[key, label]];
      }),
    );
  };
}

function termsIn(change: DefinitionChange, side: "before" | "after"): Term[] {
  switch (change.part) {
    case "formula":
    case "condition":
      return change[side] ? [change[side]] : [];
    case "aggregate":
      return [change[side].of, change[side].of_b].flatMap((t) => t ?? []);
    case "rows":
    case "result":
      return change[side] ? stepTerms(change[side]) : [];
    case "field":
      return change[side] ? [change[side].term] : [];
    case "value_unit":
    case "grouping":
      return [];
  }
}

/** Where the two units' definitions part ways, with the names it takes to say so. */
function definitionChanges(base: DefinedGraph, head: DefinedGraph) {
  const [from, to] = [readerOf(base), readerOf(head)];
  const measured = ({ output_columns }: DefinedGraph) =>
    output_columns.filter((c) => c.role === "measure");
  const [before, after] = [from.definition(measured(base)), to.definition(measured(head))];
  const comparison = new Comparison(from, to, before, after);
  type Measure = Definition["measures"][number];
  const primary = (x: Measure, y: Measure) =>
    x.key === base.unit.primary_measure && y.key === head.unit.primary_measure;
  const pairs = pairUp(before.measures, after.measures, [(x, y) => x.key === y.key, primary]);
  for (const [x, y] of pairs)
    if (x && y) comparison.measure(x, y);
    else comparison.lone(x, y);
  const { changes } = comparison;
  const affected = changes.flatMap(({ affects }) =>
    affects.flatMap(({ measure, figure }) => [measure, ...(figure ? [figure] : [])]),
  );
  const labels = (side: Side, definition: Definition, at: "before" | "after") => {
    const refs = changes.flatMap((c) =>
      (c.part === "rows" || c.part === "result") && c[at] ? stepRefs(c[at]) : [],
    );
    return labelsOf(
      side,
      changes.flatMap((c) => termsIn(c, at)),
      definition,
    )([...affected, ...refs]);
  };
  return {
    changes,
    labels: { base: labels(from, before, "before"), head: labels(to, after, "after") },
  };
}

/**
 * The steps of `unit` with calls folded, but for those that `other` holds unfolded: those are
 * opened just as far, so that the same step stands on both sides.
 */
function stepsBeside(unit: AnalysisUnit, other: AnalysisUnit, registry: UnitResolver) {
  const written = new Map(other.nodes.map((n) => [n.id, n]));
  const opened = (linkCalls(unit, registry, []) ?? []).flatMap(({ node: { id }, alias_of }) => {
    if (!alias_of) return [];
    // Unfolded, the callee's output goes by the id of the call and its other steps start with it.
    const beside = written.get(id);
    const open = beside
      ? beside.op !== "call"
      : [...written.keys()].some((other) => other.startsWith(`${id}__`));
    return open ? [id] : [];
  });
  return expandCalls(unit, registry, new Set(opened));
}

/** Steps written differently, each beside its counterpart: the step of the same id or content. */
function stepChanges(baseUnit: AnalysisUnit, headUnit: AnalysisUnit, registry: UnitResolver) {
  const base = stepsBeside(baseUnit, headUnit, registry);
  const head = stepsBeside(headUnit, baseUnit, registry);
  const byId = new Map(base.map((e) => [e.node.id, e]));
  /** Ids of `head` steps in terms of `base`. */
  const ids = new Map<string, string>(
    head.flatMap(({ node }) => (byId.has(node.id) ? [[node.id, node.id]] : [])),
  );
  const said = ({ node }: ExpandedNode, id = (x: string) => x) =>
    canonical(formatHybridStep(renameNodeRefs(node, id)));
  const free = new Map(base.filter((e) => !ids.has(e.node.id)).map((e) => [e.node.id, e]));
  // Inputs come before the steps that read them, so their counterparts are settled by then.
  for (const e of head) {
    if (ids.has(e.node.id) || !nodeInputs(e.node).every((input) => ids.has(input))) continue;
    for (const candidate of free.keys()) {
      const id = (x: string) => (x === e.node.id ? candidate : (ids.get(x) ?? x));
      if (said(e, id) !== said(free.get(candidate)!)) continue;
      ids.set(e.node.id, candidate);
      free.delete(candidate);
      break;
    }
  }
  const pins: PinChange[] = [];
  const steps: StepChange[] = [];
  let unchanged_steps = 0;
  const changed = (e: ExpandedNode, before?: CanonicalHybridStep, after?: CanonicalHybridStep) => {
    const { label, id } = e.node;
    const { authored_step, call_path } = e.origin ?? {};
    steps.push({
      site: {
        step: authored_step ?? id,
        ...(call_path && { via: call_path }),
        ...(label?.trim() && { title: label.trim() }),
      },
      ...(before && { before }),
      ...(after && { after }),
    });
  };
  const counterparts = new Map(
    head.flatMap((e) => (ids.has(e.node.id) ? [[ids.get(e.node.id)!, e]] : [])),
  );
  for (const was of base) {
    const is = counterparts.get(was.node.id);
    const before = formatHybridStep(was.node);
    if (!is) {
      changed(was, before);
      continue;
    }
    const after = formatHybridStep(renameNodeRefs(is.node, (x) => ids.get(x) ?? x));
    let compared = after;
    if (before.op === "call" && after.op === "call" && before.unit_id === after.unit_id) {
      const [from, to] = [before.version ?? "", after.version ?? ""];
      if (from !== to)
        pins.push({ step_id: before.id, unit_id: before.unit_id, before: from, after: to });
      compared = { ...after, version: before.version };
    }
    if (canonical(before) !== canonical(compared))
      changed({ ...is, origin: was.origin ?? is.origin }, before, formatHybridStep(is.node));
    else unchanged_steps++;
  }
  for (const e of head) if (!ids.has(e.node.id)) changed(e, undefined, formatHybridStep(e.node));
  return { steps, pins, unchanged_steps };
}

const sides = <T>(before: T | undefined, after: T | undefined) => ({
  ...(before !== undefined && { before }),
  ...(after !== undefined && { after }),
});

function paramChanges(base: AnalysisUnit, head: AnalysisUnit): ParamChange[] {
  const names = new Set([...base.params, ...head.params].map((p) => p.name));
  return [...names].flatMap((name) => {
    const [before, after] = [base, head].map((u) => u.params.find((p) => p.name === name));
    return canonical(before) === canonical(after) ? [] : [{ name, ...sides(before, after) }];
  });
}

function metadataChanges(base: AnalysisUnit, head: AnalysisUnit): MetadataChange[] {
  return (["title", "description", "domain"] as const).flatMap((field) =>
    base[field] === head[field] ? [] : [{ field, ...sides(base[field], head[field]) }],
  );
}

/** How `head` departs from `base`, both checked as their authors wrote them. */
export function diffDefinitions(
  base: DefinedGraph,
  head: DefinedGraph,
  registry: UnitResolver,
): DefinitionDiff {
  const [was, is] = [unitIdentity(base), unitIdentity(head)];
  const [before, after] = [base.unit, head.unit];
  const written = stepChanges(
    pinUnitCalls(before, registry),
    pinUnitCalls(after, registry),
    registry,
  );
  const params = paramChanges(before, after);
  const metadata = metadataChanges(before, after);
  const reworded = [written.steps, written.pins, params, metadata].some((list) => list.length);
  const equivalence: Equivalence =
    was.calculation !== is.calculation
      ? "calculation"
      : was.interface !== is.interface
        ? "interface"
        : reworded
          ? "wording"
          : "identical";
  const ref = ({ id, version, title }: AnalysisUnit) => ({ id, version, title });
  return {
    base: ref(before),
    head: ref(after),
    equivalence,
    ...(equivalence === "calculation"
      ? definitionChanges(base, head)
      : { changes: [], labels: { base: {}, head: {} } }),
    ...written,
    params,
    ...(before.primary_measure !== after.primary_measure && {
      primary_measure: sides(before.primary_measure, after.primary_measure),
    }),
    ...(metadata.length && { metadata }),
  };
}

/**
 * A derived unit against the official version it was derived from, where that is on file and both
 * are open to the viewer.
 */
export function derivedDiff(
  unit: AnalysisUnit,
  context: Omit<DefinitionInput, "unit">,
): DefinitionDiff | undefined {
  if (unit.status !== "derived" || !unit.lineage) return undefined;
  const parent = context.registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
  if (!parent) return undefined;
  const [base, head] = [parent, unit].map((u) => checkDefinition({ ...context, unit: u }));
  if (!base!.ok || !head!.ok) return undefined;
  return diffDefinitions(base!.checked, head!.checked, context.registry);
}
