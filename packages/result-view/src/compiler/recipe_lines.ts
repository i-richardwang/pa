import {
  type CanonicalHybridStep,
  type DefinitionDiff,
  type HybridDerivedCol,
  type HybridHorizonGuard,
  type HybridMeasure,
  type HybridWindowExpr,
  type MetricChange,
  type ParamDef,
  QUANTITY_LABEL,
  type QuantityKind,
} from "@pa/kernel/protocol";

/** One line of a recipe laid out for reading, indented by `depth`. */
export interface RecipeLine {
  depth: number;
  name?: string;
  value?: string;
  /** The author's own name of what the line holds. */
  note?: string;
}

const STEP_LABEL: Record<CanonicalHybridStep["op"], string> = {
  scan: "读取",
  survey_summarize: "汇总问卷",
  attach_survival: "对照在职",
  call: "引用指标",
  filter: "筛选",
  select: "选取列",
  derive: "计算列",
  dedupe: "去重",
  window: "窗口计算",
  aggregate: "分组汇总",
  union: "合并",
  sort_limit: "排序",
  left_join: "左关联",
  full_join: "全关联",
  inner_join: "内关联",
  semi_join: "保留匹配",
  anti_join: "剔除匹配",
};
export const stepLabel = (step: CanonicalHybridStep): string =>
  step.op === "sort_limit" && step.limit !== undefined ? "排序取前" : STEP_LABEL[step.op];

/** `head` with `body` indented below it. */
const block = (head: Omit<RecipeLine, "depth">, body: readonly RecipeLine[] = []): RecipeLine[] => [
  { depth: 0, ...head },
  ...body.map((line) => ({ ...line, depth: line.depth + 1 })),
];

/** `name: value`; a list of plain values on one line, a syntax tree field by field. */
function field(name: string | undefined, value: unknown): RecipeLine[] {
  const named = name === undefined ? {} : { name };
  if (typeof value !== "object" || value === null) return block({ ...named, value: String(value) });
  if (!Array.isArray(value))
    return block(
      name === undefined ? { value: "-" } : named,
      Object.entries(value).flatMap(([key, item]) => field(key, item)),
    );
  return value.some((item) => typeof item === "object" && item !== null)
    ? block(
        named,
        value.flatMap((item) => field(undefined, item)),
      )
    : block({ ...named, value: value.length ? value.join(", ") : "[]" });
}
const optional = (name: string, value: unknown) => (value === undefined ? [] : field(name, value));

/** Every entry of a record, by a renderer that knows what the record holds. */
const each = <T>(
  name: string,
  entries: Record<string, T> | undefined,
  lines: (key: string, value: T) => RecipeLine[],
) =>
  entries
    ? block(
        { name },
        Object.entries(entries).flatMap(([key, value]) => lines(key, value)),
      )
    : [];

const noted = ({ title, quantity }: { title?: string; quantity?: QuantityKind }) => {
  const note = [title, quantity && QUANTITY_LABEL[quantity]].filter(Boolean).join(" · ");
  return note ? { note } : {};
};

function measureLines(name: string, measure: HybridMeasure): RecipeLine[] {
  if (measure.op === "safe_ratio")
    return block({ name, value: measure.op, ...noted(measure) }, [
      ...measureLines("numerator", measure.numerator),
      ...measureLines("denominator", measure.denominator),
    ]);
  const args: (string | number)[] = [measure.column ?? "*"];
  if (measure.op === "corr") args.push(measure.column_b);
  if (measure.op === "quantile") args.push(measure.quantile);
  const { where } = measure;
  const condition = typeof where === "string" ? ` where ${where}` : "";
  return block(
    { name, value: `${measure.op}(${args.join(", ")})${condition}`, ...noted(measure) },
    condition ? [] : optional("where", where),
  );
}

function windowLines(name: string, window: HybridWindowExpr): RecipeLine[] {
  const { fn, column, offset, frame } = window;
  const of = column ?? (fn === "count" ? "*" : undefined);
  const call = `${fn}(${[of, offset].filter((arg) => arg !== undefined).join(", ")})`;
  return block({ name, value: frame ? `${call} ${frame}` : call, ...noted(window) });
}

function columnLines(name: string, column: HybridDerivedCol): RecipeLine[] {
  if (typeof column === "string") return field(name, column);
  const { expr } = column;
  return typeof expr === "string"
    ? block({ name, value: expr, ...noted(column) })
    : block({ name, ...noted(column) }, field("expr", expr));
}

type SelectedColumns = Extract<CanonicalHybridStep, { op: "select" }>["cols"];
const selectedLines = (cols: SelectedColumns): RecipeLine[] =>
  cols.every((col) => typeof col === "string")
    ? field("cols", cols)
    : block(
        { name: "cols" },
        cols.flatMap((col) => {
          if (typeof col === "string") return field(undefined, col);
          const { column, as, title } = col;
          return block({ value: as === undefined ? column : `${column} as ${as}`, note: title });
        }),
      );

const guardLines = (guard: HybridHorizonGuard | undefined): RecipeLine[] =>
  guard
    ? block({ name: "horizon_guard" }, [
        ...field("anchor_col", guard.anchor_col),
        ...field("window", guard.window),
        ...field("policy", guard.policy),
        ...optional("flag_column", guard.flag_column),
      ])
    : [];

/** The fields of a step below its heading, which carries its id, operator and label. */
export function stepLines(step: CanonicalHybridStep): RecipeLine[] {
  switch (step.op) {
    case "scan":
      return [
        ...field("source", step.source),
        ...field("time", step.time),
        ...optional("alias_org_context", step.alias_org_context),
      ];
    case "survey_summarize":
      return [
        ...field("source", step.source),
        ...field("time", step.time),
        ...optional("where", step.where),
        ...each("answer_derive", step.answer_derive, columnLines),
        ...field("by", step.by),
        ...each("measures", step.measures, measureLines),
        ...optional("alias_org_context", step.alias_org_context),
      ];
    case "attach_survival":
      return [
        ...field("from", step.from),
        ...field("source", step.source),
        ...field("time", step.time),
        ...field("entity_col", step.entity_col),
        ...optional("extra_on", step.extra_on),
        ...optional("right_prefix", step.right_prefix),
        ...guardLines(step.horizon_guard),
      ];
    case "call":
      return [
        ...field("unit_id", step.unit_id),
        ...optional("version", step.version),
        ...(Object.keys(step.args).length ? each("args", step.args, field) : []),
      ];
    case "filter":
      return [...field("from", step.from), ...field("where", step.where)];
    case "select":
      return [...field("from", step.from), ...selectedLines(step.cols)];
    case "derive":
      return [...field("from", step.from), ...each("cols", step.cols, columnLines)];
    case "dedupe":
      return [
        ...field("from", step.from),
        ...field("by", step.by),
        ...field("order", step.order),
        ...field("keep", step.keep),
      ];
    case "window":
      return [
        ...field("from", step.from),
        ...field("by", step.by),
        ...field("order", step.order),
        ...each("functions", step.functions, windowLines),
      ];
    case "aggregate":
      return [
        ...field("from", step.from),
        ...field("by", step.by),
        ...each("measures", step.measures, measureLines),
      ];
    case "union":
      return [...field("inputs", step.inputs), ...field("mode", step.mode)];
    case "sort_limit":
      return [
        ...field("from", step.from),
        ...field("order", step.order),
        ...optional("limit", step.limit),
      ];
    case "left_join":
    case "full_join":
    case "inner_join":
    case "semi_join":
    case "anti_join":
      return [
        ...field("left", step.left),
        ...field("right", step.right),
        ...field("on", step.on),
        ...optional("right_prefix", step.right_prefix),
        ...optional("org_attribution", step.org_attribution),
        ...guardLines(step.horizon_guard),
      ];
  }
}

export function paramLines({ name, type, title, default: fallback }: ParamDef): RecipeLine[] {
  if (fallback === undefined) return block({ name, value: type, note: title });
  const [line, ...rest] = field(undefined, fallback);
  const value = [type, line?.value].filter((x) => x !== undefined).join(" = ");
  return [{ depth: 0, name, value, note: title }, ...rest];
}

export type SignedLine = RecipeLine & { sign?: "+" | "−" };

/**
 * What it takes to turn `before` into `after`: lines taken out, lines put in, and of those that stay
 * only the ones a changed line stands under.
 */
export function diffLines(
  before: readonly RecipeLine[],
  after: readonly RecipeLine[],
): SignedLine[] {
  const same = (a: RecipeLine, b: RecipeLine) =>
    a.depth === b.depth && a.name === b.name && a.value === b.value && a.note === b.note;
  const common = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      common[i]![j] = same(before[i]!, after[j]!)
        ? common[i + 1]![j + 1]! + 1
        : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  const merged: SignedLine[] = [];
  let [i, j] = [0, 0];
  while (i < before.length || j < after.length) {
    const [a, b] = [before[i], after[j]];
    if (a && b && same(a, b)) {
      merged.push(a);
      [i, j] = [i + 1, j + 1];
    } else if (a && (!b || common[i + 1]![j]! >= common[i]![j + 1]!)) {
      merged.push({ ...a, sign: "−" });
      i++;
    } else {
      merged.push({ ...b!, sign: "+" });
      j++;
    }
  }
  const above: SignedLine[] = [];
  const kept = new Set<SignedLine>();
  for (const line of merged) {
    above[line.depth] = line;
    if (line.sign) for (const held of above.slice(0, line.depth + 1)) kept.add(held);
  }
  return merged.filter((line) => kept.has(line));
}

/** Steps of the edited recipe that no longer read as the base has them. */
export const changedSteps = ({ steps, pins }: DefinitionDiff): ReadonlySet<string> =>
  new Set([
    ...steps.flatMap(({ site, after }) => site.via?.[0] ?? after?.id ?? []),
    ...pins.map(({ step_id }) => step_id),
  ]);

/** Keys of the figures and measures that go by the name they had, though they changed. */
export const keptNames = ({ changes }: DefinitionDiff): ReadonlySet<string> =>
  new Set(
    changes.flatMap(({ affects }) =>
      affects.flatMap(({ measure, figure, name_kept }) => (name_kept ? (figure ?? measure) : [])),
    ),
  );

/** The same for the metrics a view calls, by the keys the view's own definition knows them under. */
export const keptInCalls = (calls: readonly MetricChange[]): ReadonlySet<string> =>
  new Set(
    calls.flatMap(({ use_id, diff }) => [...keptNames(diff)].map((key) => `${use_id}.${key}`)),
  );
