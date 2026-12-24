// Expressions of a recipe as terms of a definition. A term's `fp` is made of its operator and the
// `fp` of its parts, so it follows what a column stands for and not what it is called.

import type { Term, TermOp } from "../protocol/reading.ts";
import type { Scalar } from "../protocol/types.ts";
import { compared, fingerprint, operands } from "./digest.ts";
import type { BinaryOp, Expr } from "./ir.ts";
import { isPeriodEdge, periodEdge, type TimeExpr } from "./temporal.ts";

type OpTerm = Extract<Term, { t: "op" }>;

const fps = (terms: readonly Term[]) => terms.map((t) => t.fp);
export const unorderedFps = (terms: readonly Term[]) => fps(terms).toSorted();

/** `as`: what sets this operation apart where `op` and the parts alone do not. */
export const opTerm = (op: TermOp, args: Term[], as: unknown = [op, fps(args)]): OpTerm => ({
  t: "op",
  op,
  args,
  fp: fingerprint(["op", as]),
});
/** A division that is empty where the denominator is zero, by whichever way it is written. */
export const ratioTerm = (left: Term, right: Term): Term =>
  opTerm("/", [left, right], ["safe_div", [left.fp, right.fp]]);
export const literalTerm = (value: Scalar, scalar?: string): Term => ({
  t: "literal",
  value,
  fp: fingerprint(["literal", value, scalar]),
});
export const CLOCK_TERM = opTerm("clock", []);

const COMPARISON = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
} as const satisfies Partial<Record<BinaryOp, TermOp>>;

const isOp = (t: Term, op: TermOp): t is OpTerm => t.t === "op" && t.op === op;

/** Conditions joined by AND, where the one lowest and one highest value of a thing make a range. */
function allOf(parts: Term[]): Term {
  const bounds = (op: ">=" | "<=", fp: string) =>
    parts.filter((p): p is OpTerm => isOp(p, op) && p.args[0]!.fp === fp);
  const joined = parts.flatMap((part): Term[] => {
    if (!isOp(part, ">=") && !isOp(part, "<=")) return [part];
    const value = part.args[0]!;
    const [low, high] = [bounds(">=", value.fp), bounds("<=", value.fp)];
    if (low.length !== 1 || high.length !== 1) return [part];
    // The range stands where its lowest value stood.
    if (part.op === "<=") return [];
    return [opTerm("between", [value, part.args[1]!, high[0]!.args[1]!])];
  });
  return joined.length === 1 ? joined[0]! : opTerm("and", joined, ["and", unorderedFps(joined)]);
}

/** The conditions that must all hold for `where` to. */
export const conditionsOf = (where: Term | undefined): Term[] =>
  !where ? [] : isOp(where, "and") ? where.args : [where];

/** Puts expressions into terms: `column` says what a column stands for, `param` what a parameter does. */
export class TermWriter {
  constructor(
    private readonly column: (name: string) => Term,
    private readonly param: (name: string) => Term,
  ) {}

  expr(e: Expr): Term {
    const part = (x: Expr) => this.expr(x);
    switch (e.kind) {
      case "col":
        return this.column(e.name);
      case "param":
        return this.param(e.name);
      case "lit":
        return literalTerm(e.value, e.scalar);
      case "time_eval":
        return this.time(e.time);
      case "binary":
        return this.binary(e);
      case "unary": {
        const { arg } = e;
        if (e.op !== "not") return opTerm(e.op, [part(arg)]);
        return arg.kind === "in_set" ? this.membership("not_in", arg) : opTerm("not", [part(arg)]);
      }
      case "in_set":
        return this.membership("in", e);
      case "contains":
        return opTerm("contains", [part(e.arg), part(e.value)]);
      case "case_when":
        return opTerm("case_when", [
          ...e.branches.flatMap((b) => [part(b.when), part(b.result)]),
          e.else ? part(e.else) : literalTerm(null),
        ]);
      case "coalesce":
        return opTerm("coalesce", e.args.map(part));
      case "date_diff":
        return opTerm("date_diff", [part(e.from), part(e.to), literalTerm(e.unit)]);
      case "date_trunc":
        return opTerm("date_trunc", [part(e.arg), literalTerm(e.unit)]);
      case "extract":
        return opTerm(e.part, [part(e.arg)]);
    }
  }

  private membership(op: "in" | "not_in", { arg, values }: Extract<Expr, { kind: "in_set" }>) {
    const [value, members] = [this.expr(arg), values.map((v) => this.expr(v))];
    return opTerm(op, [value, ...members], [op, value.fp, unorderedFps(members)]);
  }

  private binary(written: Extract<Expr, { kind: "binary" }>): Term {
    const e = compared(written);
    switch (e.op) {
      case "and":
        return allOf(operands(e, "and").map((x) => this.expr(x)));
      case "or": {
        const parts = operands(e, "or").map((x) => this.expr(x));
        return opTerm("or", parts, ["or", unorderedFps(parts)]);
      }
      case "+":
      case "*": {
        const [left, right] = [this.expr(e.left), this.expr(e.right)];
        const chained = e.left.kind === "binary" && e.left.op === e.op && isOp(left, e.op);
        return opTerm(e.op, [...(chained ? left.args : [left]), right]);
      }
      case "safe_div":
      case "/":
      case "-": {
        const args = [this.expr(e.left), this.expr(e.right)];
        return opTerm(e.op === "-" ? "-" : "/", args, [e.op, fps(args)]);
      }
      default:
        return opTerm(COMPARISON[e.op], [this.expr(e.left), this.expr(e.right)]);
    }
  }

  time(t: TimeExpr): Term {
    if (isPeriodEdge(t)) {
      const { edge, grain } = periodEdge(t.kind);
      return opTerm(edge === "start" ? "date_trunc" : "period_end", [
        this.time(t.of),
        literalTerm(grain),
      ]);
    }
    switch (t.kind) {
      case "clock":
        return CLOCK_TERM;
      case "shift":
      case "shift_event":
        return opTerm("date_add", [this.time(t.of), literalTerm(t.amount), literalTerm(t.unit)]);
      case "event_col":
        return this.column(t.column);
      case "param_ref":
        return this.param(t.param);
      default:
        return literalTerm(t.value, t.kind);
    }
  }
}
