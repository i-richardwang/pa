import type { CheckedNode } from "./check_context.ts";
import { own } from "../protocol/types.ts";
import { and, caseWhen, type ReferenceExpr, type Scope } from "./reference_expr.ts";
import type { MeasureSpec } from "./ir.ts";
import type { SuppressionCondition } from "./suppression.ts";
import { COPIES_ONE_ROW, lacksSupport } from "./sql_semantics.ts";

export function hidden(flags: string[], s: Scope) {
  return flags.map((f) => `COALESCE(${s.col(f)}, FALSE)`).join(" OR ");
}

export function masked(value: string, flags: string[] | undefined, s: Scope) {
  if (!flags?.length) return value;
  const test = lacksSupport(flags, s.col);
  return `CASE WHEN ${test} THEN NULL ELSE ${value} END`;
}

function support(
  c: Extract<SuppressionCondition, { kind: "below_k" }>,
  s: Scope,
  x: ReferenceExpr,
) {
  const tests = c.predicates.map((p) =>
    p.kind === "where" ? x.expr(p.expr, s) : `${s.col(p.column)} IS NOT NULL`,
  );
  const key = c.support_key ? s.col(c.support_key) : "1";
  const value = tests.length ? `CASE WHEN ${and(tests)} THEN ${key} END` : key;
  return `COUNT(${c.support_key ? "DISTINCT " : ""}${value}) >= ${c.k}`;
}

/** A NULL inherited flag on an empty unclocked roll-up is distinct from a below-k group. */
function suppressed(c: SuppressionCondition, s: Scope, x: ReferenceExpr): string {
  switch (c.kind) {
    case "below_k":
      return `NOT (${support(c, s, x)})`;
    case "any":
      return `(${c.parts.map((p) => suppressed(p, s, x)).join(" OR ")})`;
    case "group_key":
      return `MAX(CASE WHEN ${lacksSupport(c.flags, s.col)} THEN 1 ELSE 0 END) = 1`;
    case "all_hidden":
      return `MIN(CASE WHEN ${hidden(c.flags, s)} THEN 1 ELSE 0 END) = 1`;
    case "inherited": {
      const where = c.where ? ` AND (${x.expr(c.where, s).text}) IS NOT FALSE` : "";
      return `MAX(CASE WHEN (${hidden(c.flags, s)})${where} THEN 1 ELSE 0 END) = 1`;
    }
  }
}

export function protectedAggregate(
  c: CheckedNode,
  name: string,
  measure: MeasureSpec | undefined,
  s: Scope,
  x: ReferenceExpr,
  pad: string,
) {
  const plan = c.suppression;
  const flag = measure ? plan && own(plan.measures, name) : name;
  const condition = flag ? plan?.flags.find((f) => f.name === flag)?.condition : undefined;
  if (!measure) return suppressed(condition!, s, x);
  const value = x.measure(measure, s, condition ? `${pad}       ` : pad).text;
  if (!condition) return value;
  if (condition.kind === "below_k") return caseWhen(support(condition, s, x), value, "NULL", pad);
  const test = suppressed(condition, s, x);
  return caseWhen(test, "NULL", value, pad);
}

export function windowProtection(
  c: CheckedNode,
  name: string,
  fn: string,
  s: Scope,
  part: string,
  over: string,
  copy: (arg: string) => string,
) {
  const flag = own(c.window_flags ?? {}, name);
  const row = own(c.type.columns, name)?.suppression_flags?.filter((f) => f !== flag?.name);
  if (!flag) return { row };
  const any = (flags: string[]) => `MAX(CASE WHEN ${hidden(flags, s)} THEN 1 ELSE 0 END)`;
  const tests: string[] = [];
  if (flag.partition.length) tests.push(`${any(flag.partition)} OVER (${part}) = 1`);
  if (flag.frame.length)
    tests.push(
      COPIES_ONE_ROW.has(fn)
        ? `${copy(hidden(flag.frame, s))}${over}`
        : `${any(flag.frame)}${over} = 1`,
    );
  return { row, test: tests.map((t) => `COALESCE(${t}, FALSE)`).join(" OR ") };
}
