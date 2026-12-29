import { z } from "zod";
import { HybridWindowExprSchema, MeasureOpSchema, type MeasureOp } from "./hybrid_shape.ts";
import { periodText } from "./period.ts";
import {
  ParamTypeSchema,
  QuantityKindSchema,
  ScalarSchema,
  TimeUnitSchema,
  TRUST_BADGE_LABEL,
  TrustBadgeSchema,
  ValueUnitSchema,
  type CalendarGrain,
  type ParamType,
  type TimeUnit,
  type TrustBadge,
  type ValueUnit,
} from "./schema_primitives.ts";
import { own, type QuantityKind, type Scalar } from "./types.ts";
import { scalarLabel, ViewFilterSchema, type ViewFilter } from "./view_filter.ts";
import { versionLabel } from "./view_spec.ts";

/**
 * What a unit computes, as one tree. A `Definition` follows from the unit alone and leaves nothing
 * out of what its measures depend on; `RunFacts` holds what one run bound and met.
 *
 * Every part carries `fp`, a content hash. Two parts with the same `fp` compute the same thing: it
 * covers everything beneath a part, and nothing of how or where it was written, which is what
 * `Site` is for. It is the only test of sameness; titles are never compared.
 */
export type Fp = string;
const FpSchema = z.string().regex(/^[0-9a-f]{16}$/);

/** Where a part was written: the step, the calls that lead to it, and the name its author gave. */
export interface Site {
  step: string;
  /** Calls between the unit being read and the unit `step` belongs to, outermost first. */
  via?: string[];
  title?: string;
}
export const SiteSchema: z.ZodType<Site> = z.strictObject({
  step: z.string(),
  via: z.array(z.string()).min(1).optional(),
  title: z.string().min(1).optional(),
});

export interface MetricRef {
  id: string;
  version: string;
  title: string;
  status?: TrustBadge;
}
export const MetricRefSchema: z.ZodType<MetricRef> = z.strictObject({
  id: z.string(),
  version: z.string(),
  title: z.string(),
  status: TrustBadgeSchema.optional(),
});

export interface NamedColumn {
  column: string;
  title: string;
}
export const NamedColumnSchema: z.ZodType<NamedColumn> = z.strictObject({
  column: z.string(),
  title: z.string(),
});

const TermOpSchema = z.enum([
  "+",
  "-",
  "*",
  "/",
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  /** Two or more parts each; every other comparison and arithmetic but `+` and `*` takes two. */
  "and",
  "or",
  "not",
  "is_null",
  "is_not_null",
  /** The value, then the members of the set; a list parameter is one of them. */
  "in",
  "not_in",
  /** The value, then its lowest and highest. */
  "between",
  "contains",
  "coalesce",
  /** A condition and its result by turns, then the result where none holds. */
  "case_when",
  /** The observation point. */
  "clock",
  /** From, to, and the unit counted in. */
  "date_diff",
  /** A date, how many, and the unit. */
  "date_add",
  /** First and last day of the period a date falls in: the date, then the grain. */
  "date_trunc",
  "period_end",
  "year",
  "month",
  /**
   * The value held by the row a join found, empty where it found none: one that another key than the
   * row's own led to, or a group that need not be there. What the groups were filtered to follows.
   */
  "matched",
  /** The value each branch of a union brings, in order. */
  "union",
]);
export type TermOp = z.infer<typeof TermOpSchema>;
const WindowFnSchema = HybridWindowExprSchema.shape.fn;
export type WindowFn = z.infer<typeof WindowFnSchema>;

/** An expression, whose leaves name what else the `Definition` holds. */
export type Term = { fp: Fp } & (
  | { t: "column"; source: string; column: string; title: string }
  /** A column some step computes row by row: a key of `Rows.fields`. */
  | { t: "field"; key: string }
  /** A key of `Definition.figures`. */
  | { t: "figure"; key: string }
  /** A key of `Definition.uses`. Its `fp` is that of the called measure itself. */
  | { t: "use"; key: string }
  /** `RunFacts.bound_params` holds the value a run gave it; in a use, `bound_args` does. */
  | { t: "param"; name: string; title: string }
  | { t: "literal"; value: Scalar }
  | { t: "op"; op: TermOp; args: Term[] }
  | {
      t: "window";
      fn: WindowFn;
      of?: Term;
      partition: Term[];
      order: OrderTerm[];
      offset?: number;
      frame?: "running" | "partition";
    }
  /** What `step` computes is longer than anyone reads. */
  | { t: "elided"; step: string }
);
export interface OrderTerm {
  term: Term;
  direction: "asc" | "desc";
}
export const TermSchema: z.ZodType<Term> = z.lazy(() =>
  z.discriminatedUnion("t", [
    z.strictObject({
      t: z.literal("column"),
      fp: FpSchema,
      source: z.string(),
      column: z.string(),
      title: z.string(),
    }),
    z.strictObject({ t: z.enum(["field", "figure", "use"]), fp: FpSchema, key: z.string() }),
    z.strictObject({ t: z.literal("param"), fp: FpSchema, name: z.string(), title: z.string() }),
    z.strictObject({ t: z.literal("literal"), fp: FpSchema, value: ScalarSchema }),
    z.strictObject({
      t: z.literal("op"),
      fp: FpSchema,
      op: TermOpSchema,
      args: z.array(TermSchema),
    }),
    z.strictObject({
      t: z.literal("window"),
      fp: FpSchema,
      fn: WindowFnSchema,
      of: TermSchema.optional(),
      partition: z.array(TermSchema),
      order: orderTerms,
      offset: z.number().int().optional(),
      frame: z.enum(["running", "partition"]).optional(),
    }),
    z.strictObject({ t: z.literal("elided"), fp: FpSchema, step: z.string() }),
  ]),
);
const orderTerms: z.ZodType<OrderTerm[]> = z.lazy(() =>
  z.array(z.strictObject({ term: TermSchema, direction: z.enum(["asc", "desc"]) })),
);

/** One aggregate over one set of rows, which may themselves be aggregated. */
export interface Figure {
  fp: Fp;
  /** `title`: the name the author gave the measure; absent where a draft gives none. */
  site: Site;
  fn: MeasureOp;
  value_unit?: ValueUnit;
  of?: Term;
  /** The second column of `corr`. */
  of_b?: Term;
  quantile?: number;
  where?: Term;
  /** A key of `Definition.rows`. */
  rows: string;
  by: NamedColumn[];
  /** Sums up everyone while the result around it is grouped. */
  overall?: true;
}
const FigureSchema: z.ZodType<Figure> = z.strictObject({
  fp: FpSchema,
  site: SiteSchema,
  fn: MeasureOpSchema,
  value_unit: ValueUnitSchema.optional(),
  of: TermSchema.optional(),
  of_b: TermSchema.optional(),
  quantile: z.number().optional(),
  where: TermSchema.optional(),
  rows: z.string(),
  by: z.array(NamedColumnSchema),
  overall: z.literal(true).optional(),
});

/** A `field` before rows are aggregated, the `window` itself after. */
interface WindowColumn {
  title: string;
  term: Term;
}
interface JoinTarget {
  target_title: string;
  on: [Term, Term][];
}
/** One step on the way from a source to the rows a figure sums up. `site.title` is its label. */
export type RowStep = { fp: Fp; site: Site } & (
  | {
      r: "read";
      source: string;
      source_title: string;
      time: string;
      time_label: string;
      /** What the source leaves out for every reader. */
      scope?: Term;
    }
  | { r: "filter"; where: Term }
  /**
   * Rows set against those of `with`, a key of `Definition.rows`. `both` and `left` keep rows
   * nothing matches, `matched` drops them; `present` and `absent` only test for a match.
   */
  | ({
      r: "match";
      keep: "both" | "left" | "matched" | "present" | "absent";
      with: string;
      /** Left-hand relation title for aggregated result joins, so membership stays explicit. */
      left_title?: string;
      /** Leaf key in `Definition.figures` or `Definition.uses` naming the left side when unique. */
      left_ref?: string;
      /** Leaf key in `Definition.figures` or `Definition.uses` naming the right side when unique. */
      target_ref?: string;
      /** Whose organization the outcome counts by, where the author settled it here. */
      org_context?: string;
    } & JoinTarget)
  | ({
      r: "survival";
      source: string;
      time: string;
      time_label: string;
      scope?: Term;
    } & JoinTarget)
  | {
      r: "horizon";
      anchor: Term;
      amount: number;
      unit: TimeUnit;
      policy: "exclude_immature" | "flag_immature";
    }
  | { r: "dedupe"; by: Term[]; order: OrderTerm[]; keep: "first" | "last" }
  | { r: "limit"; limit: number; order: OrderTerm[] }
  /** Columns computed across rows; the rows stay as they are. */
  | { r: "window"; columns: WindowColumn[] }
  /** The rows of several others put together, by their keys in `Definition.rows`. */
  | { r: "union"; mode: "all" | "distinct"; rows: string[] }
  /** One row per group of the rows `of`; a called metric's result has none, its use says more. */
  | { r: "group"; by: NamedColumn[]; of?: string; use?: string }
  | { r: "anonymous_survey" }
);
const row = { fp: FpSchema, site: SiteSchema };
const joinTarget = {
  target_title: z.string(),
  on: z.array(z.tuple([TermSchema, TermSchema])),
};
export const RowStepSchema: z.ZodType<RowStep> = z.discriminatedUnion("r", [
  z.strictObject({
    ...row,
    r: z.literal("read"),
    source: z.string(),
    source_title: z.string(),
    time: z.string(),
    time_label: z.string(),
    scope: TermSchema.optional(),
  }),
  z.strictObject({ ...row, r: z.literal("filter"), where: TermSchema }),
  z.strictObject({
    ...row,
    r: z.literal("match"),
    keep: z.enum(["both", "left", "matched", "present", "absent"]),
    with: z.string(),
    left_title: z.string().optional(),
    left_ref: z.string().optional(),
    target_ref: z.string().optional(),
    org_context: z.string().optional(),
    ...joinTarget,
  }),
  z.strictObject({
    ...row,
    r: z.literal("survival"),
    source: z.string(),
    time: z.string(),
    time_label: z.string(),
    scope: TermSchema.optional(),
    ...joinTarget,
  }),
  z.strictObject({
    ...row,
    r: z.literal("horizon"),
    anchor: TermSchema,
    amount: z.number(),
    unit: TimeUnitSchema,
    policy: z.enum(["exclude_immature", "flag_immature"]),
  }),
  z.strictObject({
    ...row,
    r: z.literal("dedupe"),
    by: z.array(TermSchema),
    order: orderTerms,
    keep: z.enum(["first", "last"]),
  }),
  z.strictObject({ ...row, r: z.literal("limit"), limit: z.number().int(), order: orderTerms }),
  z.strictObject({
    ...row,
    r: z.literal("window"),
    columns: z.array(z.strictObject({ title: z.string(), term: TermSchema })),
  }),
  z.strictObject({
    ...row,
    r: z.literal("union"),
    mode: z.enum(["all", "distinct"]),
    rows: z.array(z.string()),
  }),
  z.strictObject({
    ...row,
    r: z.literal("group"),
    by: z.array(NamedColumnSchema),
    of: z.string().optional(),
    use: z.string().optional(),
  }),
  z.strictObject({ ...row, r: z.literal("anonymous_survey") }),
]);

/** A column computed row by row. */
export interface Field {
  fp: Fp;
  site: Site;
  title: string;
  term: Term;
}
export const FieldSchema: z.ZodType<Field> = z.strictObject({
  fp: FpSchema,
  site: SiteSchema,
  title: z.string(),
  term: TermSchema,
});

/** Rows as one step leaves them. `steps` starts at a `read`, a `union` or a `group`. */
export interface Rows {
  id: string;
  /** Which rows these are; columns computed along the way do not change it. */
  fp: Fp;
  steps: RowStep[];
  /** Computed columns the steps, and the figures over these rows, refer to. */
  fields?: Record<string, Field>;
  org_context?: string;
}
const RowsSchema: z.ZodType<Rows> = z.strictObject({
  id: z.string(),
  fp: FpSchema,
  steps: z.array(RowStepSchema),
  fields: z.record(z.string(), FieldSchema).optional(),
  org_context: z.string().optional(),
});

/** What a call passes for one parameter of the unit it calls. */
export interface BoundArg {
  /** Title of the parameter. */
  title: string;
  type: ParamType;
  /** Absent while the parameter it forwards is unbound. */
  value?: unknown;
  /** An override on the view may be removed to follow this parameter's default. */
  has_default?: true;
  /** The parameter of the calling unit it forwards. */
  param?: string;
}

const MetricGroupingSchema = z
  .strictObject({
    value: z.array(z.string().min(1)).optional(),
    required: z.array(z.string().min(1)).min(1).optional(),
    forwarded: z.literal(true).optional(),
  })
  .refine(
    ({ value, required }) => !required || required.every((key) => value?.includes(key)),
    "required 必须包含在 value 中",
  );
export type MetricGrouping = z.infer<typeof MetricGroupingSchema>;

/** One call of a metric; two calls under different arguments are two uses. */
export interface MetricUse {
  /** Its own key in `Definition.uses`. */
  key: string;
  unit_id: string;
  version: string;
  local?: true;
  title: string;
  description?: string;
  status: TrustBadge;
  measure_key: string;
  measure_title?: string;
  grouping?: MetricGrouping;
  bound_args: Record<string, BoundArg>;
  by: NamedColumn[];
  overall?: true;
  site: Site;
  /** The called unit's own definition, whose sites are the callee's, for this one measure. */
  reading: Definition;
}

/** Versions and arguments can change without changing which measure an edit refers to. */
export function sameMeasureSource(
  a: Pick<MetricUse, "unit_id" | "measure_key">,
  b: Pick<MetricUse, "unit_id" | "measure_key">,
): boolean {
  return a.unit_id === b.unit_id && a.measure_key === b.measure_key;
}

const MetricUseSchema: z.ZodType<MetricUse> = z.strictObject({
  key: z.string(),
  unit_id: z.string(),
  version: z.string(),
  local: z.literal(true).optional(),
  title: z.string(),
  description: z.string().optional(),
  status: TrustBadgeSchema,
  measure_key: z.string(),
  measure_title: z.string().optional(),
  grouping: MetricGroupingSchema.optional(),
  bound_args: z.record(
    z.string(),
    z.strictObject({
      title: z.string(),
      type: ParamTypeSchema,
      value: z.unknown().optional(),
      has_default: z.literal(true).optional(),
      param: z.string().optional(),
    }),
  ),
  by: z.array(NamedColumnSchema),
  overall: z.literal(true).optional(),
  site: SiteSchema,
  reading: z.lazy(() => DefinitionSchema),
});

export interface MeasureDef {
  key: string;
  title: string;
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
  formula: Term;
  /** Direct unmodified `use` keys whose `matched` wrapper carries no extra restriction or ambiguity. */
  plain_uses?: string[];
}
export interface Definition {
  /** The unit's `calculation`, whatever its dimensions are bound to. */
  fp: Fp;
  measures: MeasureDef[];
  figures: Record<string, Figure>;
  uses: Record<string, MetricUse>;
  rows: Record<string, Rows>;
  /** Steps every aggregated row passes on its way to the output; the rows of a `match` hold theirs. */
  result: RowStep[];
  /** Organization attribution of everything here; rows that differ name their own. */
  org_context?: string;
}
export const DefinitionSchema: z.ZodType<Definition> = z.strictObject({
  fp: FpSchema,
  measures: z.array(
    z.strictObject({
      key: z.string(),
      title: z.string(),
      quantity: QuantityKindSchema.optional(),
      value_unit: ValueUnitSchema.optional(),
      formula: TermSchema,
      plain_uses: z.array(z.string()).min(1).optional(),
    }),
  ),
  figures: z.record(z.string(), FigureSchema),
  uses: z.record(z.string(), MetricUseSchema),
  rows: z.record(z.string(), RowsSchema),
  result: z.array(RowStepSchema),
  org_context: z.string().optional(),
});

/** A protection one run applied. A viewer who may read everything meets no `viewer_scope`. */
export type GovernanceGate =
  | { kind: "viewer_scope"; clauses: { orgs: string[]; dept_ids: string[] }[] }
  | { kind: "anonymous"; k: number }
  | { kind: "min_support"; thresholds: number[] }
  | { kind: "suppressed"; thresholds: number[]; cells: number }
  | {
      kind: "censored";
      /** The metric that applied the observation window, even if it is absent from the output. */
      subject?: string;
      /** Outputs whose values depend on this population. */
      columns: string[];
      /** Outputs where this population helps decide which groups are included. */
      selection?: string[];
      amount: number;
      unit: TimeUnit;
      k: number;
      /** `count` is `null` when the row count or distinct support falls below `k`. */
      excluded: { clock_label: string; count: number | null }[];
    };
export const ObservationExclusionSchema = z.strictObject({
  kind: z.literal("censored"),
  subject: z.string().min(1).optional(),
  columns: z.array(z.string().min(1)),
  selection: z.array(z.string().min(1)).min(1).optional(),
  amount: z.number(),
  unit: TimeUnitSchema,
  k: z.number().int(),
  excluded: z
    .array(
      z.strictObject({ clock_label: z.string(), count: z.number().int().positive().nullable() }),
    )
    .min(1),
});
export const GovernanceGateSchema: z.ZodType<GovernanceGate> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("viewer_scope"),
    clauses: z.array(z.strictObject({ orgs: z.array(z.string()), dept_ids: z.array(z.string()) })),
  }),
  z.strictObject({ kind: z.literal("anonymous"), k: z.number().int() }),
  z.strictObject({ kind: z.literal("min_support"), thresholds: z.array(z.number().int()) }),
  z.strictObject({
    kind: z.literal("suppressed"),
    thresholds: z.array(z.number().int()),
    cells: z.number().int().positive(),
  }),
  ObservationExclusionSchema,
]);

export interface RunFacts {
  /** Every parameter of the unit that ran, with its value; a view has none, its uses bind theirs. */
  bound_params: Record<string, unknown>;
  clock_points: string[];
  watermarks: { source_id: string; source_title: string; through: string }[];
  view_filters: { title: string; filter: ViewFilter; value_unit?: ValueUnit }[];
  gates: GovernanceGate[];
}
export const RunFactsSchema: z.ZodType<RunFacts> = z.strictObject({
  bound_params: z.record(z.string(), z.unknown()),
  clock_points: z.array(z.string()),
  watermarks: z.array(
    z.strictObject({ source_id: z.string(), source_title: z.string(), through: z.string() }),
  ),
  view_filters: z.array(
    z.strictObject({
      title: z.string(),
      filter: ViewFilterSchema,
      value_unit: ValueUnitSchema.optional(),
    }),
  ),
  gates: z.array(GovernanceGateSchema),
});

export const TIME_UNIT_LABEL: Record<TimeUnit, string> = { day: "天", month: "个月", year: "年" };
/** Names of a period's first and last day. */
export const PERIOD_EDGE_LABEL: Record<
  Exclude<CalendarGrain, "day">,
  { start: string; end: string }
> = {
  week: { start: "当周周一", end: "当周周日" },
  month: { start: "月初", end: "月末" },
  quarter: { start: "季初", end: "季末" },
  year: { start: "年初", end: "年末" },
};

/** What a term is put in words with. */
export interface TermContext {
  /** Names of figures, uses and fields by key, as `resolveLeafLabels` settles them. */
  labels: Readonly<Record<string, string>>;
  /** Values in place of parameters: `RunFacts.bound_params`, or the defaults of a definition. */
  params?: Readonly<Record<string, unknown>>;
  /** Direct `use` keys whose `matched` wrapper may omit the `对应记录的` prefix in display text. */
  plainUses?: ReadonlySet<string>;
}

const SYMBOL: Partial<Record<TermOp, string>> = {
  "+": " + ",
  "-": " − ",
  "*": " × ",
  "/": " ÷ ",
  "=": " = ",
  "!=": " ≠ ",
  "<": " < ",
  "<=": " ≤ ",
  ">": " > ",
  ">=": " ≥ ",
  and: "，且 ",
  or: " 或 ",
  in: " ∈ ",
  not_in: " ∉ ",
  contains: " 包含 ",
};
/** How tightly an operator binds; what is missing here needs no brackets. */
const BINDS: Partial<Record<TermOp, number>> = {
  or: 1,
  and: 2,
  "=": 3,
  "!=": 3,
  "<": 3,
  "<=": 3,
  ">": 3,
  ">=": 3,
  in: 3,
  not_in: 3,
  between: 3,
  contains: 3,
  is_null: 3,
  is_not_null: 3,
  "+": 4,
  "-": 4,
  "*": 5,
  "/": 5,
};
const COUNTED: Record<TimeUnit, string> = { day: "天数", month: "月数", year: "年数" };
const GRAIN_LABEL: Record<CalendarGrain, string> = {
  day: "日",
  week: "周",
  month: "月",
  quarter: "季度",
  year: "年",
};

function valueText(value: unknown): string {
  if (Array.isArray(value)) return value.map(valueText).join("、");
  if (value === null) return "空";
  if (typeof value === "boolean") return scalarLabel(value);
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A value under its own title where it has one: a column is never put in words by its key. */
export function termText(term: Term, ctx: TermContext): string {
  switch (term.t) {
    case "column":
      return term.title;
    case "field":
    case "figure":
    case "use":
      return own(ctx.labels, term.key) ?? "未命名的计算";
    case "param": {
      const value = ctx.params && own(ctx.params, term.name);
      return value === undefined ? `〈${term.title}〉` : valueText(value);
    }
    case "literal":
      return valueText(term.value);
    case "elided":
      return "过长而未展开的计算";
    case "window":
      return windowText(term, ctx);
    case "op":
      return opText(term, ctx);
  }
}

function opText({ op, args }: Extract<Term, { t: "op" }>, ctx: TermContext): string {
  const text = (i: number) => termText(args[i]!, ctx);
  const literal = (i: number) => {
    const arg = args[i];
    return arg?.t === "literal" ? arg.value : undefined;
  };
  /** Operand `i`, in brackets where the operator around it would tear it apart. */
  const operand = (i: number) => {
    const arg = args[i]!;
    const [outer, inner] = [BINDS[op], arg.t === "op" ? BINDS[arg.op] : undefined];
    if (outer === undefined || inner === undefined || inner > outer) return text(i);
    const chains = arg.t === "op" && arg.op === op && ["+", "*", "and", "or"].includes(op);
    const leading = i === 0 && inner === outer && outer > 3;
    return chains || leading ? text(i) : `（${text(i)}）`;
  };
  /** A period by the day it is counted from: a record's date falls in one, a named day opens it. */
  const dated = (edge: string, period: string) => {
    if (args[0]!.t === "op" && args[0]!.op === "clock") return edge;
    const recorded = (t: Term): boolean =>
      t.t === "column" || t.t === "field" || (t.t === "op" && t.args.some(recorded));
    return recorded(args[0]!) ? `${text(0)}所在${period}` : `${text(0)}${edge}`;
  };
  switch (op) {
    case "in":
    case "not_in": {
      const members = args.slice(1).map((_, i) => text(i + 1));
      return `${operand(0)}${SYMBOL[op]}${members.join("、")}`;
    }
    case "between":
      return `${operand(0)} 介于 ${operand(1)} 与 ${operand(2)} 之间`;
    case "not":
      return `不满足（${text(0)}）`;
    case "is_null":
      return `${operand(0)} 为空`;
    case "is_not_null":
      return `${operand(0)} 非空`;
    case "coalesce": {
      const rest = args.slice(1).map((_, i) => text(i + 1));
      const kept = args[0]!.t === "op" ? `（${text(0)}）` : text(0);
      return args.length === 2 && literal(1) === 0
        ? `${kept}（缺失时按 0 计算）`
        : `${kept}（为空时取 ${rest.join("，再取 ")}）`;
    }
    case "case_when": {
      const result = (i: number) => (literal(i) === null ? "为空" : `取 ${text(i)}`);
      const branches: string[] = [];
      for (let i = 0; i + 1 < args.length; i += 2) branches.push(`${text(i)} 时${result(i + 1)}`);
      return `［${branches.join("；")}；否则${result(args.length - 1)}］`;
    }
    case "clock":
      return "观察时点";
    case "date_diff":
      return `${text(0)}至${text(1)}的${COUNTED[literal(2) as TimeUnit]}`;
    case "date_add": {
      const amount = Number(literal(1));
      const unit = TIME_UNIT_LABEL[literal(2) as TimeUnit];
      return `${text(0)}${amount < 0 ? "前" : "后"} ${Math.abs(amount)} ${unit}`;
    }
    case "date_trunc":
    case "period_end": {
      const grain = literal(1) as CalendarGrain;
      const edges = grain === "day" ? { start: "当天", end: "当天" } : PERIOD_EDGE_LABEL[grain];
      return op === "date_trunc"
        ? dated(edges.start, GRAIN_LABEL[grain])
        : dated(edges.end, edges.end);
    }
    case "year":
      return `${text(0)}的年份`;
    case "month":
      return `${text(0)}的月份`;
    case "matched": {
      const inner = args[0]!;
      const kept = args.slice(1).map((_, i) => text(i + 1));
      if (!kept.length && inner.t === "use" && ctx.plainUses?.has(inner.key)) return text(0);
      const unwrappedPlain =
        inner.t === "op" &&
        inner.op === "matched" &&
        inner.args.length === 1 &&
        inner.args[0]?.t === "use" &&
        ctx.plainUses?.has(inner.args[0].key);
      const value = inner.t === "op" && !unwrappedPlain ? `（${text(0)}）` : text(0);
      return kept.length ? `${value}（限 ${kept.join("，且 ")}）` : `对应记录的${value}`;
    }
    case "union": {
      const names = args.map((_, i) => text(i));
      return names.every((name) => name === names[0])
        ? (names[0] ?? "")
        : `各分支的${names.join("、")}`;
    }
    default:
      return args.map((_, i) => operand(i)).join(SYMBOL[op]);
  }
}

const orderText = (order: readonly OrderTerm[], ctx: TermContext) =>
  order
    .map(({ term, direction }) => `${termText(term, ctx)}${direction === "asc" ? "升序" : "降序"}`)
    .join("、");
const listText = (terms: readonly Term[], ctx: TermContext) =>
  terms.map((term) => termText(term, ctx)).join("、");
const titlesOf = (columns: readonly NamedColumn[]) => columns.map((c) => c.title).join("、");

function windowText(term: Extract<Term, { t: "window" }>, ctx: TermContext): string {
  const { fn, partition, order, offset = 1, frame } = term;
  const of = term.of ? termText(term.of, ctx) : "行";
  // Ordered rows are summed up to the current one unless the whole partition is asked for.
  const running = frame ? frame === "running" : order.length > 0;
  const summed = (word: string) => `${of}的${running ? "累计" : ""}${word}`;
  const value = {
    row_number: "序号",
    rank: "排名",
    dense_rank: "连续排名",
    lag: `前 ${offset} 行的${of}`,
    lead: `后 ${offset} 行的${of}`,
    first_value: `首行的${of}`,
    last_value: `末行的${of}`,
    sum: summed("合计"),
    avg: summed("平均值"),
    min: summed("最小值"),
    max: summed("最大值"),
    count: summed("计数"),
  }[fn];
  const within = [
    partition.length ? `按${listText(partition, ctx)}分组` : "在全部记录内",
    ...(order.length ? [`按${orderText(order, ctx)}排列`] : []),
  ];
  return `${within.join("、")}的${value}`;
}

/** How an aggregate sums its rows up, its condition aside. */
export function aggregateText(
  { fn, of, of_b, quantile = 0.5 }: Pick<Figure, "fn" | "of" | "of_b" | "quantile">,
  ctx: TermContext,
): string {
  const column = of ? termText(of, ctx) : "";
  switch (fn) {
    case "count":
      return of ? `统计${column}不为空的记录数` : "统计记录数";
    case "count_distinct":
      return `按${column}去重计数`;
    case "sum":
      return `${column}求和`;
    case "avg":
      return `${column}取平均`;
    case "min":
      return `${column}取最小值`;
    case "max":
      return `${column}取最大值`;
    case "quantile":
      return quantile === 0.5
        ? `${column}取中位数`
        : `${column}取 ${Number((quantile * 100).toFixed(2))} 分位数`;
    case "corr":
      return `${column}与${of_b ? termText(of_b, ctx) : ""}的相关系数`;
  }
}

const matchText = (on: readonly [Term, Term][], ctx: TermContext) => {
  const keys = on.map((pair) => pair.map((term) => termText(term, ctx)));
  const text = keys.map(([left, right]) => (left === right ? left : `${left} 对应 ${right}`));
  return text.length ? `（按${text.join("、")}匹配）` : "";
};

/** `unit`: what one of the rows a step is taken over stands for. */
export function formatRowStep(
  step: RowStep,
  ctx: TermContext,
  unit: "记录" | "分组" = "记录",
): string {
  switch (step.r) {
    case "read":
      return `读取「${step.source_title}」${step.time_label}${step.scope ? `，仅含 ${termText(step.scope, ctx)}` : ""}`;
    case "filter":
      return `仅保留 ${termText(step.where, ctx)}`;
    case "match": {
      const targetName = (step.target_ref && own(ctx.labels, step.target_ref)) || step.target_title;
      const target = `「${targetName}」`;
      const keys = matchText(step.on, ctx);
      const leftName = (step.left_ref && own(ctx.labels, step.left_ref)) || step.left_title;
      if (unit === "分组" && leftName) {
        const left = `「${leftName}」`;
        const same = leftName === targetName;
        const text = {
          both: same ? "保留两侧全部分组" : `保留${left}与${target}全部分组`,
          left: `仅保留${left}中的分组`,
          matched: same ? "仅保留两侧共有的分组" : `仅保留${left}与${target}共有的分组`,
          present: `仅保留在${target}中出现的分组`,
          absent: `剔除在${target}中出现的分组`,
        }[step.keep];
        return `${text}${keys}`;
      }
      const text = {
        both: `与${target}合并对齐，两侧都保留`,
        left: `关联${target}`,
        matched: `仅保留能对应到${target}的${unit}`,
        present: `仅保留在${target}中出现的${unit}`,
        absent: `剔除在${target}中出现的${unit}`,
      }[step.keep];
      return `${text}${keys}${step.keep === "left" ? `，仅保留左侧${unit}` : ""}`;
    }
    case "survival":
      return `对照「${step.target_title}」核对是否仍在职${matchText(step.on, ctx)}`;
    case "horizon":
      return `按${termText(step.anchor, ctx)}起算，未满 ${step.amount} ${TIME_UNIT_LABEL[step.unit]}观察期的样本自动${step.policy === "exclude_immature" ? "排除" : "标记"}`;
    case "dedupe":
      return `按${listText(step.by, ctx)}去重，${orderText(step.order, ctx)}取${step.keep === "first" ? "首" : "末"}条`;
    case "limit":
      return `按${orderText(step.order, ctx)}取前 ${step.limit} 条`;
    case "window":
      return `逐行计算${step.columns.map(({ title }) => `「${title}」`).join("、")}`;
    case "union":
      return `合并 ${step.rows.length} 个分支${step.mode === "distinct" ? "并去除重复记录" : ""}`;
    case "group": {
      const who = step.use ? own(ctx.labels, step.use) : undefined;
      const grouping = step.by.length ? `按${titlesOf(step.by)}汇总，每组一行` : "全部汇总为一行";
      return who ? `「${who}」（${grouping}）` : grouping;
    }
    case "anonymous_survey":
      return "匿名问卷只按安全维度汇总";
  }
}

export function formatGovernanceGate(gate: GovernanceGate): string {
  switch (gate.kind) {
    case "viewer_scope": {
      const layers = gate.clauses.map(({ orgs, dept_ids }) =>
        [...orgs.map((o) => `组织「${o}」`), ...dept_ids.map((id) => `部门 ${id} 及其下级`)].join(
          "、",
        ),
      );
      return layers.every(Boolean)
        ? `按你的数据权限，只统计${layers.join("，且属于")}`
        : "你的账号没有可查看的组织范围，结果为空";
    }
    case "anonymous":
      return gate.k > 0
        ? `匿名问卷只按安全维度汇总，不足 ${gate.k} 份答卷的结果已隐藏`
        : "匿名问卷只按安全维度汇总，不关联个人身份";
    case "min_support":
      return `人数不足 ${gate.thresholds.join("、")} 人的分组已隐藏`;
    case "suppressed":
      return `人数不足 ${gate.thresholds.join("、")} 人的单元格已隐藏，共 ${gate.cells} 处`;
    case "censored": {
      const amounts = gate.excluded.map(({ clock_label, count }) => {
        const amount = count === null ? "排除数量受保护" : `${count} 条`;
        return gate.excluded.length > 1 ? `${periodText(clock_label)} ${amount}` : amount;
      });
      const subject = gate.subject ? `${gate.subject} · ` : "";
      return `${subject}未满 ${gate.amount} ${TIME_UNIT_LABEL[gate.unit]}观察期的样本已自动排除${amounts.length ? `（${amounts.join("、")}）` : ""}`;
    }
  }
}

/** The terms directly inside `term`. */
export function termChildren(term: Term): Term[] {
  if (term.t === "op") return term.args;
  if (term.t !== "window") return [];
  return [...(term.of ? [term.of] : []), ...term.partition, ...term.order.map((o) => o.term)];
}

/** A subtraction or division of a figure by itself, whose result says nothing about the data. */
export interface DegenerateTerm {
  term: Extract<Term, { t: "op" }>;
  reason: string;
}
const DEGENERATE: Partial<Record<TermOp, string>> = {
  "/": "分子与分母为同一计算结果",
  "-": "相减的两项为同一计算结果",
};

/** Every place in `formula` where both sides of `÷` or `−` compute the same thing. */
export function degenerateTerms(formula: Term): DegenerateTerm[] {
  const inner = termChildren(formula).flatMap(degenerateTerms);
  const reason = formula.t === "op" ? DEGENERATE[formula.op] : undefined;
  if (!reason || formula.t !== "op") return inner;
  const [left, right] = formula.args;
  return left!.fp === right!.fp ? [{ term: formula, reason }, ...inner] : inner;
}

/** The sole computed operand of a scalar wrapper. CASE conditions do not contribute a result. */
export function scalarOperand<T>(
  op: string,
  args: readonly T[],
  literal: (arg: T) => Scalar | undefined,
): T | undefined {
  if (op === "coalesce")
    return args.slice(1).every((a) => literal(a) !== undefined) ? args[0] : undefined;
  if (op === "/" || op === "safe_div") {
    const divisor = literal(args[1]!);
    return typeof divisor === "number" && divisor !== 0 ? args[0] : undefined;
  }
  if (op !== "case_when" && op !== "+" && op !== "-" && op !== "*") return;
  let operand: T | undefined;
  for (const [i, arg] of args.entries()) {
    if (op === "case_when" && i % 2 === 0 && i < args.length - 1) continue;
    const value = literal(arg);
    if (value === undefined) {
      if (operand !== undefined) return;
      operand = arg;
    } else if (op !== "case_when" && (typeof value !== "number" || (op === "*" && value === 0)))
      return;
  }
  return operand;
}

/** Follow a single result through calls and scalar wrappers without discarding other operands. */
export function formulaRoot(definition: Definition, term: Term): Term {
  if (term.t === "use") {
    const nested = own(definition.uses, term.key)?.reading;
    const formula = nested?.measures[0]?.formula;
    if (nested && formula) return formulaRoot(nested, formula);
  }
  if (term.t === "op") {
    const inner = scalarOperand(term.op, term.args, (t) =>
      t.t === "literal" ? t.value : undefined,
    );
    if (inner) return formulaRoot(definition, inner);
  }
  return term;
}

/** Everything a term refers to by key, what those figures are made of included. */
function referredKeys(
  terms: readonly Term[],
  definition: Definition,
): { keys: Set<string>; elided: boolean } {
  const keys = new Set<string>();
  let elided = false;
  const fields = fieldsOf(definition);
  const visit = (term: Term) => {
    if (term.t === "elided") elided = true;
    if ("key" in term) {
      if (keys.has(term.key)) return;
      keys.add(term.key);
      const figure = own(definition.figures, term.key);
      for (const part of [figure?.of, figure?.of_b, figure?.where]) if (part) visit(part);
      const field = own(fields, term.key);
      if (field) visit(field.term);
    }
    for (const child of termChildren(term)) visit(child);
  };
  for (const term of terms) visit(term);
  return { keys, elided };
}

const fieldsOf = (definition: Definition): Record<string, Field> =>
  Object.assign({}, ...Object.values(definition.rows).map((r) => r.fields ?? {})) as Record<
    string,
    Field
  >;

/** Rows a step refers to; the result of a called metric has none, its use says more. */
export function referredRows(step: RowStep): string[] {
  if (step.r === "match") return [step.with];
  if (step.r === "union") return step.rows;
  return step.r === "group" && step.of ? [step.of] : [];
}

/** Leaf keys (`figures` or `uses`) a row step names directly for wording disambiguation. */
export function stepRefs(step: RowStep): string[] {
  if (step.r === "match")
    return [step.left_ref, step.target_ref].filter((k): k is string => k !== undefined);
  return step.r === "group" && step.use ? [step.use] : [];
}

export interface DirectRead {
  fp: Fp;
  source: string;
  source_title: string;
  time_label: string;
}

/**
 * The lone top-level source read of a direct single-figure measure when no nested read or survival
 * step enters its row pipeline. Shared by summary tickets and reading views so source and period
 * deduplication uses one exact rule.
 */
export function directReadOf(
  definition: Definition,
  primaryMeasure?: string,
): DirectRead | undefined {
  const measure =
    (primaryMeasure
      ? definition.measures.find((item) => item.key === primaryMeasure)
      : undefined) ?? definition.measures[0];
  if (measure?.formula.t !== "figure") return undefined;
  const figure = own(definition.figures, measure.formula.key);
  const rows = figure && own(definition.rows, figure.rows);
  if (!rows) return undefined;
  const reads = rows.steps.filter((step) => step.r === "read");
  if (reads.length !== 1) return undefined;
  const seen = new Set<string>([rows.id]);
  const hasOtherRead = (steps: readonly RowStep[], top: boolean): boolean =>
    steps.some((step) => {
      if (step.r === "survival") return true;
      if (!top && step.r === "read") return true;
      return referredRows(step).some((id) => {
        if (seen.has(id)) return false;
        seen.add(id);
        const child = own(definition.rows, id);
        return !!child && hasOtherRead(child.steps, false);
      });
    });
  if (hasOtherRead(rows.steps, true)) return undefined;
  const [read] = reads;
  return {
    fp: read!.fp,
    source: read!.source,
    source_title: read!.source_title,
    time_label: read!.time_label,
  };
}

/** The terms a step is made of. */
export function stepTerms(step: RowStep): Term[] {
  switch (step.r) {
    case "read":
      return step.scope ? [step.scope] : [];
    case "filter":
      return [step.where];
    case "match":
      return step.on.flat();
    case "survival":
      return [...step.on.flat(), ...(step.scope ? [step.scope] : [])];
    case "horizon":
      return [step.anchor];
    case "dedupe":
      return [...step.by, ...step.order.map((o) => o.term)];
    case "limit":
      return step.order.map((o) => o.term);
    case "window":
      return step.columns.map((c) => c.term);
    default:
      return [];
  }
}

/** Whether a definition's post-aggregation pipeline (or a callee's) can change which groups exist. */
const altersRows = (def: Definition): boolean =>
  def.result.some((step) => step.r !== "window") ||
  Object.values(def.uses).some((u) => altersRows(u.reading));

/**
 * What the figure, use or computed column `key` computes, equal exactly for those that compute the
 * same. A use answers for the groups its metric leaves, so its full output identity counts whenever
 * any result step alters group membership.
 */
export function identityOf(definition: Definition, key: string): string | undefined {
  const { figures, uses } = definition;
  const reading = own(uses, key)?.reading;
  if (reading) {
    const formula = reading.measures[0]!.formula.fp;
    return altersRows(reading) ? `${formula} ${reading.fp}` : formula;
  }
  return (own(figures, key) ?? own(fieldsOf(definition), key))?.fp;
}

interface Named {
  key: string;
  identity: string;
  base: string;
}

/**
 * Names, by key, for the figures and uses `measure` comes down to, or for all there are without
 * one, and for every computed column. Parts of one `identityOf` share a name and any others
 * never do: each goes by the name its author gave it, or by what it computes, and namesakes are
 * told apart by the plainest aspect of theirs that differs.
 */
export function resolveLeafLabels(
  measure: Pick<MeasureDef, "formula"> | undefined,
  definition: Definition,
): Record<string, string> {
  const { figures, uses, rows } = definition;
  const fields = fieldsOf(definition);
  /** Names before namesakes are told apart, which the words of a figure's own parts are made of. */
  const plain: TermContext & { labels: Record<string, string> } = { labels: {} };
  function settle(key: string) {
    if (Object.hasOwn(plain.labels, key)) return;
    const [figure, use, field] = [own(figures, key), own(uses, key), own(fields, key)];
    plain.labels[key] = "";
    for (const part of referredKeys(
      [figure?.of, figure?.of_b].flatMap((t) => t ?? []),
      definition,
    ).keys)
      settle(part);
    const name = figure?.site.title ?? use?.title ?? field?.title;
    const whole = figure?.overall || use?.overall ? "（整体）" : "";
    plain.labels[key] = `${name ?? (figure ? aggregateText(figure, plain) : key)}${whole}`;
  }
  for (const key of [figures, uses, fields].flatMap((part) => Object.keys(part))) settle(key);

  /** What tells a part from its namesakes, one list per aspect, the plainest aspect first. */
  function traitsOf(key: string): string[][] {
    const by = (columns: readonly NamedColumn[]) => columns.map((c) => `按${c.title}`);
    const figure = own(figures, key);
    if (figure) {
      const from = own(rows, figure.rows);
      const reads = (from?.steps ?? []).flatMap((s) => (s.r === "read" ? [s] : []));
      const rules = (from?.steps ?? []).filter((s) => s.r !== "read" && s.r !== "group");
      return [
        reads.map((s) => s.source_title),
        reads.map((s) => s.time_label),
        [
          ...(figure.where ? [termText(figure.where, plain)] : []),
          ...rules.map((s) => formatRowStep(s, plain)),
        ],
        by(figure.by),
        [aggregateText(figure, plain)],
        from?.org_context ? [from.org_context] : [],
        [`步骤「${figure.site.step}」`],
        [key],
      ];
    }
    const use = own(uses, key);
    if (use)
      return [
        use.measure_title ? [use.measure_title] : [],
        by(use.by),
        Object.values(use.bound_args).map(({ title, value }) =>
          value === undefined ? `${title} = 〈${title}〉` : `${title} = ${valueText(value)}`,
        ),
        [versionLabel(use)],
        [use.unit_id],
        [`步骤「${use.site.step}」`],
        [key],
      ];
    const field = own(fields, key);
    return field ? [[termText(field.term, plain)], [`步骤「${field.site.step}」`], [key]] : [[key]];
  }

  const allSteps = [...definition.result, ...Object.values(rows).flatMap((r) => r.steps)];
  const terms = [...(measure ? [measure.formula] : []), ...allSteps.flatMap(stepTerms)];
  const referred = referredKeys(terms, definition);
  const keys = new Set([
    ...referred.keys,
    ...(measure && !referred.elided
      ? allSteps.flatMap(stepRefs)
      : [figures, uses].flatMap((part) => Object.keys(part))),
    ...Object.keys(fields),
  ]);
  const named = [...keys].flatMap((key): Named[] => {
    const identity = identityOf(definition, key);
    return identity ? [{ key, identity, base: plain.labels[key]! }] : [];
  });
  /** One name each, given to whichever of the equals was met first. */
  const distinct = [...Map.groupBy(named, (n) => n.identity).values()];
  const labels: Record<string, string> = {};
  const taken = new Set<string>();
  for (const namesakes of Map.groupBy(distinct, ([first]) => first!.base).values()) {
    const traits = namesakes.map(([first]) =>
      namesakes.length > 1 ? traitsOf(first!.key) : ([] as string[][]),
    );
    const notes = tellApart(traits);
    for (const [i, same] of namesakes.entries()) {
      const { base, key } = same[0]!;
      let label = notes[i] ? `${base}（${notes[i]}）` : base;
      if (taken.has(label)) label += `（${key}）`;
      taken.add(label);
      for (const n of same) labels[n.key] = label;
    }
  }
  return labels;
}

/** The same argument in a query control, a caption or a comparison. */
export function argumentText(value: unknown): string {
  if (value == null) return "未设置";
  if (Array.isArray(value) && !value.length) return "整体";
  return valueText(value);
}

/** How a metric call qualifies its title, independent of the grouping of the view. */
export function argumentLabels(args: MetricUse["bound_args"]): string[] {
  return Object.values(args).flatMap(({ title, value }) =>
    value === undefined ? [] : [`${title} ${argumentText(value)}`],
  );
}

/**
 * Titles of the columns `uses` yield, one each. Columns of one title are told apart by the plainest
 * thing that sets the calls behind them apart; columns of equal calls stay alike, as their figures.
 */
export function columnTitles(uses: readonly MetricUse[]): string[] {
  const titles = uses.map((use) => use.measure_title ?? use.title);
  const traits = uses.map((use) => [
    [use.title],
    argumentLabels(use.bound_args),
    [TRUST_BADGE_LABEL[use.status]],
    [versionLabel(use)],
  ]);
  return titles.map((title, i) => {
    const alike = titles.flatMap((other, at) => (other === title ? [at] : []));
    const note = tellApart(alike.map((at) => traits[at]!))[alike.indexOf(i)];
    return note ? `${title}（${note}）` : title;
  });
}

/** The shortest note per namesake that makes every one of them different; none for a lone one. */
function tellApart(namesakes: string[][][]): string[] {
  if (namesakes.length < 2) return namesakes.map(() => "");
  const aspects = Array.from({ length: Math.max(...namesakes.map((n) => n.length)) }, (_, i) => {
    const lists = namesakes.map((n) => [...new Set(n[i] ?? [])]);
    // What every namesake shares tells none of them apart.
    return lists.map((own) => own.filter((t) => !lists.every((l) => l.includes(t))).join("、"));
  });
  const distinct = (notes: string[]) => new Set(notes).size;
  const alone = aspects.find((notes) => distinct(notes) === namesakes.length);
  if (alone) return alone;
  return aspects.reduce(
    (notes, aspect) => {
      const joined = notes.map((note, i) => [note, aspect[i]].filter(Boolean).join("，"));
      return distinct(joined) > distinct(notes) ? joined : notes;
    },
    namesakes.map(() => ""),
  );
}

/**
 * Whether a measure's formula only repeats the metric's name, as 「受邀人数 = 受邀人数」, so that its
 * rows are all there is to show.
 */
export function isTautologyFormula(
  { formula }: Pick<MeasureDef, "formula">,
  { figures, uses }: Pick<Definition, "figures" | "uses">,
  metricTitle: string,
): boolean {
  if (formula.t === "use") {
    const use = own(uses, formula.key);
    return !!use && !use.overall && use.title === metricTitle.trim();
  }
  const figure = formula.t === "figure" ? own(figures, formula.key) : undefined;
  if (!figure || figure.overall || figure.of?.t === "figure" || figure.of?.t === "use")
    return false;
  return figure.site.title === metricTitle.trim();
}
