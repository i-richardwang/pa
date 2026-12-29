import type {
  Definition,
  Figure,
  MeasureDef,
  MetricUse,
  Rows,
  RowStep,
  Scalar,
  Site,
  Term,
  TermOp,
} from "@pa/kernel/protocol";

/** Same content, same hash, as the kernel stamps every part of a definition. */
const fp = (...content: unknown[]): string => {
  let hash = 0xcbf29ce484222325n;
  for (const char of JSON.stringify(content))
    hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
};

export const column = (title: string, name: string): Term => ({
  t: "column",
  source: "staff",
  column: name,
  title,
  fp: fp("column", name),
});
export const literal = (value: Scalar): Term => ({ t: "literal", value, fp: fp("literal", value) });
export const param = (name: string, title: string): Term => ({
  t: "param",
  name,
  title,
  fp: fp("param", name),
});
export const op = (name: TermOp, ...args: Term[]): Term => ({
  t: "op",
  op: name,
  args,
  fp: fp(name, ...args.map((arg) => arg.fp)),
});
export const field = (key: string, term: Term): Term => ({ t: "field", key, fp: term.fp });

type StepBody = RowStep extends infer S
  ? S extends RowStep
    ? Omit<S, "fp" | "site">
    : never
  : never;
export const step = (site: string | Site, body: StepBody): RowStep =>
  ({
    ...body,
    site: typeof site === "string" ? { step: site } : site,
    fp: fp(body),
  }) as RowStep;
export const read = (
  site: string,
  source_title: string,
  time_label: string,
  scope?: Term,
): RowStep =>
  step(site, {
    r: "read",
    source: site,
    source_title,
    time: "at(clock)",
    time_label,
    ...(scope && { scope }),
  });
export const rows = (id: string, steps: RowStep[], extra: Partial<Rows> = {}): Rows => ({
  id,
  steps,
  fp: fp(steps.map((s) => s.fp)),
  ...extra,
});

const ORG = { column: "org_name", title: "组织" };
export const EMPLOYEE = column("员工编号", "employee_id");
export const figure = (
  title: string | undefined,
  over: Rows,
  extra: Partial<Figure> = {},
): Figure => {
  const made = {
    site: { step: "summary", ...(title && { title }) },
    fn: "count_distinct" as const,
    of: EMPLOYEE,
    rows: over.id,
    by: [ORG],
    ...extra,
  };
  return { ...made, fp: fp(made.fn, made.of?.fp, made.where?.fp, over.fp, made.by) };
};

type Parts = Pick<Definition, "figures" | "uses">;
/** The term that stands for a figure or a call, by its key. */
export const leaf = ({ figures = {}, uses = {} }: Partial<Parts>, key: string): Term => {
  const made = figures[key];
  if (made) return { t: "figure", key, fp: made.fp };
  return { t: "use", key, fp: uses[key]!.reading.measures[0]!.formula.fp };
};

export function define(
  measures: (Omit<MeasureDef, "key"> & { key?: string })[],
  parts: Partial<Parts> & {
    rows?: Rows[];
    result?: RowStep[];
    org_context?: string;
  } = {},
): Definition {
  const { figures = {}, uses = {}, rows: held = [], result = [], org_context } = parts;
  return {
    fp: fp(
      measures.map(({ formula }) => formula.fp),
      result.map(({ fp: stepFp }) => stepFp),
    ),
    measures: measures.map((measure) => ({ key: "value", ...measure })),
    figures,
    uses,
    rows: Object.fromEntries(held.map((r) => [r.id, r])),
    result,
    ...(org_context && { org_context }),
  };
}

/** A metric that is one figure over one set of rows. */
export function simple(title: string, over: Rows, extra: Partial<Definition> = {}): Definition {
  const figures = { "summary.value": figure(title, over) };
  const formula = leaf({ figures }, "summary.value");
  return { ...define([{ title, formula }], { figures, rows: [over] }), ...extra };
}

export const leavers = simple(
  "离职人数",
  rows("leaves", [read("leaves", "离职事件", "年初至今")]),
  {
    org_context: "离职时点组织",
  },
);
export const headcount = simple(
  "在职人数",
  rows("staff", [read("staff", "员工月末快照", "观察月末")]),
  { org_context: "在职时点组织" },
);

export const use = (
  at: string,
  unit_id: string,
  reading: Definition,
  extra: Partial<MetricUse> = {},
): MetricUse => ({
  key: `${at}.value`,
  unit_id,
  version: "2",
  title: reading.measures[0]!.title,
  status: "certified",
  measure_key: "value",
  bound_args: {},
  by: [ORG],
  site: { step: at },
  reading,
  ...extra,
});
/** The definition of a card: one use per column, under the column's own key. */
export const cardOf = (...uses: MetricUse[]): Definition =>
  define(
    uses.map(({ key, reading }) => ({
      key,
      title: reading.measures[0]!.title,
      formula: { t: "use", key, fp: reading.measures[0]!.formula.fp },
    })),
    { uses: usesOf(...uses) },
  );
export const usesOf = (...uses: MetricUse[]) => Object.fromEntries(uses.map((u) => [u.key, u]));

/** Two results side by side, which keeps the groups of `keep`. */
export const matched = (
  keep: Extract<RowStep, { r: "match" }>["keep"],
  target_title: string,
  id: string,
): RowStep =>
  step("joined", {
    r: "match",
    keep,
    with: id,
    target_title,
    on: [[column("组织", "org_name"), column("组织", "org_name")]],
  });

const called = usesOf(use("events", "leavers", leavers), use("staff", "headcount", headcount));
/** 离职人数 ÷ 在职人数, each a metric of its own; a group without leavers counts as zero. */
export const turnover = define(
  [
    {
      title: "离职率",
      formula: op(
        "/",
        op("coalesce", leaf({ uses: called }, "events.value"), literal(0)),
        leaf({ uses: called }, "staff.value"),
      ),
    },
  ],
  {
    uses: called,
    rows: [rows("events", [step("events", { r: "group", by: [ORG] })])],
    result: [matched("left", "离职人数", "events")],
    org_context: "在职时点组织",
  },
);
