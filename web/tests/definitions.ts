import type { Definition, DefinitionDiff, MetricRef, Term } from "@pa/kernel/protocol";

/** Equal content, equal hash, as the kernel stamps every part of a definition. */
const fp = (content: string): string => Bun.hash(content).toString(16).padStart(16, "0");
const term = (content: string, rest: object) => ({ ...rest, fp: fp(content) }) as Term;

/** What a card is said to compute where a test is not about it. */
export const UNTOLD: Definition = {
  fp: fp("untold"),
  measures: [],
  figures: {},
  uses: {},
  rows: {},
  result: [],
};

/** A metric that counts the people of one source. */
export function countOf(title: string, source_title: string, key = "value"): Definition {
  const of = term("employee_id", {
    t: "column",
    source: "staff",
    column: "employee_id",
    title: "员工编号",
  });
  const counted = `count of ${title} in ${source_title}`;
  return {
    fp: fp(counted),
    measures: [{ key, title, formula: term(counted, { t: "figure", key: "n" }) }],
    figures: {
      n: {
        fp: fp(counted),
        site: { step: "base", title },
        fn: "count_distinct",
        of,
        rows: "staff",
        by: [],
      },
    },
    uses: {},
    rows: {
      staff: {
        id: "staff",
        fp: fp(source_title),
        steps: [
          {
            r: "read",
            fp: fp(source_title),
            site: { step: "base" },
            source: "staff",
            source_title,
            time: "at(clock)",
            time_label: "观察月末",
          },
        ],
      },
    },
    result: [],
  };
}

/** A metric that divides one metric by another. */
export function ratioOf(
  title: string,
  calls: readonly { unit_id: string; title: string; reading: Definition }[],
): Definition {
  const uses = calls.map(({ unit_id, title: called, reading }) => ({
    key: unit_id,
    unit_id,
    version: "1",
    title: called,
    status: "certified" as const,
    measure_key: "value",
    bound_args: {},
    by: [],
    site: { step: `call_${unit_id}` },
    reading,
  }));
  const args = uses.map(({ key, title: called }) => term(called, { t: "use", key }));
  const ratio = args.map((arg) => arg.fp).join(" / ");
  return {
    ...UNTOLD,
    fp: fp(ratio),
    measures: [
      {
        key: "value",
        title,
        quantity: "rate",
        formula: term(ratio, { t: "op", op: "/", args }),
      },
    ],
    uses: Object.fromEntries(uses.map((use) => [use.key, use])),
  };
}

/** `head` keeps only the rows of one city, which `base` does not. */
export function cityDiff(base: MetricRef, head: MetricRef, city: string): DefinitionDiff {
  const where = term(`city = ${city}`, {
    t: "op",
    op: "=",
    args: [
      term("city", { t: "column", source: "staff", column: "city", title: "城市" }),
      term(city, { t: "literal", value: city }),
    ],
  });
  return {
    base,
    head,
    equivalence: "calculation",
    changes: [
      {
        part: "rows",
        after: { r: "filter", fp: where.fp, site: { step: "city" }, where },
        step: { step: "city" },
        affects: [{ measure: "value", name_kept: false }],
      },
    ],
    labels: { base: { value: base.title }, head: { value: head.title } },
    steps: [
      {
        site: { step: "city" },
        after: { id: "city", op: "filter", from: "base", where: `city = '${city}'` },
      },
    ],
    unchanged_steps: 2,
    params: [],
    pins: [],
  };
}
