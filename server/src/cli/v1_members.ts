import type { V1Member, V1Formal } from "./v1_contract.ts";
export function stripDomain(value: string | undefined) {
  return value?.replace(/^metric_domain:/, "");
}
const simple = /^[a-z][a-z0-9_]*$/;
function rawColumn(sql: string) {
  const col = sql.trim().replace(/^\{CUBE\}\./i, "");
  if (!simple.test(col)) throw new Error(`Review custom column SQL: ${sql}`);
  return col;
}
export function convertDimension(m: V1Member, exposed: boolean) {
  const sql = m.sql ?? m.name;
  const cast = /^cast\(\s*([a-z][a-z0-9_]*)\s+as\s+varchar\s*\)$/i.exec(sql);
  const substr = /^substr\(\s*([a-z][a-z0-9_]*)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(sql.trim());
  return {
    id: m.name,
    title: m.title,
    description: m.description,
    column: rawColumn(cast?.[1] ?? substr?.[1] ?? sql),
    ...(substr
      ? {
          transform: { op: "substr" as const, start: Number(substr[2]), length: Number(substr[3]) },
        }
      : {}),
    type: m.type === "time" ? "date" : m.type,
    internal: !exposed || m.meta.internal || m.public === false || undefined,
    entity_label: m.meta.entity_label,
    value_order: m.meta.value_order,
    dimension_group: m.meta.dimension_group,
    numeric_filterable: m.meta.numeric_filterable,
    user_note: m.meta.user_note,
    ai_context: m.meta.ai_context,
  };
}
const sqlLiteral = "(?:'(?:[^']|'')*'|[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)|true|false)";
function literal(value: string) {
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return Number(value);
}
function predicate(sql: string) {
  const match = /^(?:\{CUBE\}\.)?([a-z][a-z0-9_]*)\s*(.+)$/i.exec(sql.trim());
  if (match) {
    const [, column, rest] = match;
    if (/^is\s+not\s+null$/i.test(rest)) return { column, op: "is_not_null" };
    const range = new RegExp(`^between\\s+(${sqlLiteral})\\s+and\\s+(${sqlLiteral})$`, "i").exec(
      rest,
    );
    if (range) return { column, op: "between", value: [literal(range[1]), literal(range[2])] };
    const comparison = new RegExp(`^(>=|<=|<>|!=|=|>|<)\\s*(${sqlLiteral})$`, "i").exec(rest);
    if (comparison) {
      const value = literal(comparison[2]),
        op = comparison[1];
      if (op === "=" || op === "<>" || op === "!=")
        return { column, op: op === "=" ? "one_of" : "none_of", value: [value] };
      return {
        column,
        op: ({ ">": "gt", "<": "lt", ">=": "gte", "<=": "lte" } as Record<string, string>)[op],
        value,
      };
    }
  }
  throw new Error(`Review custom filter SQL: ${sql}`);
}
function shared(
  meta: V1Member["meta"],
  fallbackWindow?: "selected" | "ytd" | { rolling_months: number },
) {
  const { grain, window, aggregation } = meta.time_contract ?? {
    aggregation: "sum" as const,
    window: fallbackWindow ?? ("selected" as const),
    grain: undefined,
  };
  if (!meta.time_contract && !meta.internal) throw new Error("Missing time_contract");
  return {
    domain: stripDomain(meta.metric_domain_id),
    time_contract: {
      aggregation,
      window: window === "year_to_date" ? "ytd" : window,
      time_constraints: grain ? { grain } : undefined,
    },
    decimals: meta.decimals,
    guards: meta.result_guards?.map((g) => ({
      kind: g.kind,
      support_metric: g.support_measure,
      threshold: g.threshold,
    })),
    incompatible_dimensions: meta.incompatible_dimensions?.map((d) => ({
      dimension: d.member,
      reason: d.reason,
    })),
    sensitivity: meta.sensitivity,
    ai_context: meta.ai_context,
  };
}
function format(m: { format?: string; type?: string }) {
  if (m.format && m.format !== "number") return m.format;
  return ["count", "countDistinct", "count_distinct"].includes(m.type ?? "")
    ? "integer"
    : "decimal";
}
function parseNumberFormula(sql: string) {
  const trimmed = sql.trim();
  const ratio =
    /^(?:1\.0\s*\*\s*)?\{([a-z][a-z0-9_]*)\}\s*\/\s*nullif\(\s*\{([a-z][a-z0-9_]*)\}\s*,\s*0\s*\)$/i.exec(
      trimmed,
    );
  if (ratio)
    return {
      op: "ratio" as const,
      left: { metric: ratio[1], missing: "null" as const },
      right: { metric: ratio[2], missing: "null" as const },
    };
  const diffRatio =
    /^(?:1\.0\s*\*\s*)?\(\s*\{([a-z][a-z0-9_]*)\}\s*-\s*\{([a-z][a-z0-9_]*)\}\s*\)\s*\/\s*nullif\(\s*\{([a-z][a-z0-9_]*)\}\s*,\s*0\s*\)$/i.exec(
      trimmed,
    );
  if (diffRatio)
    return {
      op: "ratio" as const,
      left: {
        op: "sub" as const,
        left: { metric: diffRatio[1], missing: "zero" as const },
        right: { metric: diffRatio[2], missing: "zero" as const },
      },
      right: { metric: diffRatio[3], missing: "null" as const },
    };
  const diff = /^\{([a-z][a-z0-9_]*)\}\s*-\s*\{([a-z][a-z0-9_]*)\}$/i.exec(trimmed);
  if (diff)
    return {
      op: "sub" as const,
      left: { metric: diff[1], missing: "zero" as const },
      right: { metric: diff[2], missing: "zero" as const },
    };
  return undefined;
}

export function convertMeasure(
  m: V1Member,
  dataset: string,
  exposed: boolean,
  siblings?: ReadonlyMap<string, V1Member>,
) {
  let rollingWindow: "ytd" | { rolling_months: number } | undefined;
  if (m.rolling_window) {
    const rolling = m.rolling_window;
    const months = /^(\d+) months?$/i.exec(rolling.trailing ?? "");
    if (rolling.offset && rolling.offset !== "end") throw new Error("Review rolling window offset");
    if (months && (!rolling.type || rolling.type === "fixed") && !rolling.granularity)
      rollingWindow = { rolling_months: Number(months[1]) };
    else if (rolling.type === "to_date" && rolling.granularity === "year" && !rolling.trailing)
      rollingWindow = "ytd";
    else if (rolling.trailing === "unbounded" && !rolling.type) rollingWindow = "ytd";
    else throw new Error("Review rolling window definition");
  }
  const fields = shared(m.meta, rollingWindow);
  const window = rollingWindow ?? fields.time_contract.window;
  const op = m.type === "countDistinct" ? "count_distinct" : m.type;
  const baseMeta = {
    id: m.name,
    title: m.title ?? (m.meta.internal ? m.name : undefined),
    description: m.description ?? (m.meta.internal ? m.name : undefined),
    ...fields,
    decimals: m.decimals ?? m.meta.decimals,
    time_contract: { ...fields.time_contract, window },
    format: format(m),
    internal: !exposed || m.meta.internal || m.public === false || undefined,
    capabilities: m.meta.report_calculations?.includes("percent_of_total")
      ? { percent_of_total: true }
      : undefined,
  };
  if (op === "number" && m.sql) {
    const parsedFormula = parseNumberFormula(m.sql);
    if (parsedFormula) {
      if (
        parsedFormula.op === "ratio" &&
        "metric" in parsedFormula.left &&
        parsedFormula.left.metric &&
        "metric" in parsedFormula.right &&
        parsedFormula.right.metric &&
        siblings
      ) {
        const num = siblings.get(parsedFormula.left.metric);
        const den = siblings.get(parsedFormula.right.metric);
        const denIsPeriodCount =
          den &&
          ["countDistinct", "count_distinct"].includes(den.type) &&
          rawColumn(den.sql ?? den.name) === "period_month";
        if (num && denIsPeriodCount && num.type === "count" && !num.filters?.length) {
          return {
            ...baseMeta,
            dataset,
            agg: { op: "period_average" as const, value: { op: "count" as const } },
          };
        }
      }
      return {
        ...baseMeta,
        formula: parsedFormula,
      };
    }
  }
  const where = [...(m.filters?.map((f) => predicate(f.sql)) ?? [])];
  let columnSql = m.sql;
  if (op === "avg" && columnSql) {
    const guardedAvg =
      /^case\s+when\s+(?:\{CUBE\}\.)?([a-z][a-z0-9_]*)\s+between\s+([+-]?\d+(?:\.\d+)?)\s+and\s+([+-]?\d+(?:\.\d+)?)\s+then\s+(?:\{CUBE\}\.)?\1\s+end$/i.exec(
        columnSql.trim(),
      );
    if (guardedAvg) {
      columnSql = guardedAvg[1];
      where.push({
        column: guardedAvg[1],
        op: "between",
        value: [Number(guardedAvg[2]), Number(guardedAvg[3])],
      });
    }
  }
  const avgPeriod = /^count\(\*\)\s*\/\s*count\(distinct\s+(?:\{CUBE\}\.)?period_month\)$/i.test(
    columnSql ?? "",
  );
  if (!avgPeriod && !["count", "count_distinct", "sum", "avg", "min", "max"].includes(op))
    throw new Error(`Review custom aggregation: ${m.type} ${m.sql ?? ""}`);
  if (op === "count" && columnSql && columnSql !== "*")
    throw new Error(`Review count expression: ${columnSql}`);
  const agg = avgPeriod
    ? { op: "period_average", value: { op: "count" }, where: where.length ? where : undefined }
    : {
        op,
        ...(op === "count" ? {} : { column: rawColumn(columnSql ?? m.name) }),
        where: where.length ? where : undefined,
      };
  return {
    ...baseMeta,
    dataset,
    agg,
    drilldown: m.meta.underlying_records
      ? { record_set: m.meta.underlying_records.record_set }
      : undefined,
  };
}
export function convertFormal(m: V1Formal) {
  const ref = (r: { metric_id: string; missing: string }) => ({
    metric: r.metric_id.replace(/^measure:/, ""),
    missing: r.missing,
  });
  const n = m.node;
  const formula =
    n.kind === "ratio"
      ? { op: "ratio", left: ref(n.numerator), right: ref(n.denominator) }
      : { op: "availability_guard", value: ref(n.value), availability: ref(n.availability) };
  const selection = m.record_projection?.underlying_records.selection;
  return {
    id: m.name,
    title: m.title,
    description: m.description,
    ...shared(m),
    format: format(m),
    formula,
    drilldown: selection
      ? {
          from:
            selection.kind === "measure"
              ? selection.member
              : selection.kind === "self"
                ? "value"
                : "numerator",
        }
      : undefined,
  };
}
