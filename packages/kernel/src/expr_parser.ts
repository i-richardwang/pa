import type { ZodType } from "zod";
import { ExprSchema, isValidIsoDate, type BinaryOp, type Expr } from "./ir.ts";
import {
  TimeBindingSchema,
  TimeExprSchema,
  type EventTimeExpr,
  type TimeBinding,
  type TimeExpr,
  type TimeUnit,
} from "./temporal.ts";
import { diagnostic, KernelError, type ScalarType } from "./types.ts";

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const isDateString = (s: string) => DATE_RE.test(s) && isValidIsoDate(s);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const YEAR_RE = /^\d{4}$/;
const COLUMN_RE = /^[a-z_][a-z0-9_]*$/;

/** Words that a bare identifier can never mean; columns with these names are written `"name"`. */
const RESERVED = new Set([
  "and",
  "or",
  "not",
  "is",
  "null",
  "in",
  "between",
  "true",
  "false",
  "case",
  "when",
  "then",
  "else",
  "end",
  "interval",
  "date",
  "timestamp",
  "cast",
  "clock",
]);

/** Reserved words that still read as a column when not followed by their literal or `(`. */
const COLUMN_KEYWORDS = new Set(["date", "timestamp", "cast"]);

const AGGREGATE_FNS = new Set([
  "sum",
  "count",
  "count_distinct",
  "avg",
  "mean",
  "min",
  "max",
  "median",
  "quantile",
  "percentile_cont",
  "corr",
  "safe_ratio",
  "stddev",
  "variance",
]);
const WINDOW_FNS = new Set([
  "lag",
  "lead",
  "row_number",
  "rank",
  "dense_rank",
  "first_value",
  "last_value",
  "ntile",
]);
const TIME_FNS = new Set([
  "start_of_year",
  "end_of_year",
  "start_of_month",
  "end_of_month",
  "shift",
  "shift_event",
  "event_col",
]);
const EXPR_FNS = [
  "safe_div",
  "unsafe_div",
  "coalesce",
  "contains",
  "date_diff",
  "date_trunc",
  "extract",
  "year",
  "month",
  "param",
  "time",
  "clock",
  ...TIME_FNS,
];

const SCALAR_ALIASES: Record<string, ScalarType> = {
  string: "string",
  varchar: "string",
  text: "string",
  number: "number",
  double: "number",
  float: "number",
  integer: "number",
  int: "number",
  bigint: "number",
  decimal: "number",
  boolean: "boolean",
  bool: "boolean",
  date: "date",
  timestamp: "timestamp",
};

type TokenKind = "num" | "str" | "ident" | "qident" | "date" | "op" | "eof";
interface Token {
  kind: TokenKind;
  text: string;
  pos: number;
  value?: string | number;
}

const OPERATORS = [
  "==",
  "!=",
  "<>",
  "<=",
  ">=",
  "(",
  ")",
  "[",
  "]",
  ",",
  "=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
];

function syntaxError(nodeId: string, message: string, suggestion: string): KernelError {
  return new KernelError([diagnostic("SYNTAX_ERROR", nodeId, message, suggestion)]);
}

function lex(src: string, nodeId: string, dates: boolean): Token[] {
  const tokens: Token[] = [];
  const fail = (pos: number, message: string, suggestion: string): never => {
    throw syntaxError(nodeId, `表达式「${src}」第 ${pos + 1} 个字符处${message}`, suggestion);
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const date = dates ? /^\d{4}-\d{2}(-\d{2})?(?![\w-])/.exec(rest) : null;
    if (date) {
      tokens.push({ kind: "date", text: date[0], pos: i, value: date[0] });
      i += date[0].length;
      continue;
    }
    const num = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(rest);
    if (num) {
      if (/^[A-Za-z_]/.test(src.slice(i + num[0].length)))
        fail(i, "数字后紧跟了字母", "数字与单位之间需要空格，例如 18 month");
      tokens.push({ kind: "num", text: num[0], pos: i, value: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (ident) {
      tokens.push({ kind: "ident", text: ident[0], pos: i });
      i += ident[0].length;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let value = "";
      let j = i + 1;
      for (;;) {
        if (j >= src.length)
          fail(
            i,
            ch === "'" ? "的字符串没有闭合" : "的带引号列名没有闭合",
            ch === "'" ? "字符串用单引号闭合，内部单引号写作 '' 或 \\'" : '带引号列名写作 "name"',
          );
        const c = src[j]!;
        if (c === ch) {
          if (src[j + 1] === ch) {
            value += ch;
            j += 2;
            continue;
          }
          break;
        }
        if (ch === "'" && c === "\\" && (src[j + 1] === "'" || src[j + 1] === "\\")) {
          value += src[j + 1];
          j += 2;
          continue;
        }
        value += c;
        j++;
      }
      tokens.push({
        kind: ch === "'" ? "str" : "qident",
        text: src.slice(i, j + 1),
        pos: i,
        value,
      });
      i = j + 1;
      continue;
    }
    const op = OPERATORS.find((o) => rest.startsWith(o));
    if (!op)
      fail(
        i,
        `出现无法识别的字符「${ch}」`,
        "叶子表达式只支持列名、字面量、比较/逻辑/四则运算与内置函数",
      );
    tokens.push({ kind: "op", text: op!, pos: i });
    i += op!.length;
  }
  tokens.push({ kind: "eof", text: "", pos: src.length });
  return tokens;
}

const COMPARISONS: Record<string, BinaryOp> = {
  "=": "eq",
  "==": "eq",
  "!=": "neq",
  "<>": "neq",
  "<": "lt",
  "<=": "lte",
  ">": "gt",
  ">=": "gte",
};

function normalizeUnit(word: string): TimeUnit | undefined {
  const w = word.toLowerCase().replace(/s$/, "");
  return w === "day" || w === "month" || w === "year" ? w : undefined;
}

function shiftTime(of: TimeExpr, amount: number, unit: TimeUnit): TimeExpr {
  return of.kind === "event_col" || of.kind === "shift_event"
    ? { kind: "shift_event", of, amount, unit }
    : { kind: "shift", of, amount, unit };
}

class Parser {
  private i = 0;
  constructor(
    private readonly src: string,
    private readonly tokens: Token[],
    private readonly nodeId: string,
  ) {}

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)]!;
  }
  next(): Token {
    const t = this.peek();
    if (t.kind !== "eof") this.i++;
    return t;
  }
  isOp(t: Token, op: string): boolean {
    return t.kind === "op" && t.text === op;
  }
  isKw(t: Token, kw: string): boolean {
    return t.kind === "ident" && t.text.toLowerCase() === kw;
  }

  fail(t: Token, message: string, suggestion: string): never {
    const at = t.kind === "eof" ? "表达式结尾" : `第 ${t.pos + 1} 个字符「${t.text}」`;
    throw syntaxError(this.nodeId, `表达式「${this.src}」在${at}处${message}`, suggestion);
  }
  unexpected(t: Token, expected: string): never {
    return this.fail(
      t,
      t.kind === "eof" ? `意外结束，期望${expected}` : `期望${expected}`,
      "请检查括号、逗号与运算符是否成对、完整",
    );
  }
  expectOp(op: string): Token {
    const t = this.peek();
    if (!this.isOp(t, op)) this.unexpected(t, `「${op}」`);
    return this.next();
  }
  expectKw(kw: string): void {
    if (!this.isKw(this.peek(), kw)) this.unexpected(this.peek(), ` ${kw.toUpperCase()}`);
    this.next();
  }
  expectEnd(): void {
    const t = this.peek();
    if (t.kind !== "eof")
      this.fail(t, "出现多余内容", "一个叶子槽位只能写一个完整表达式；多个条件请用 AND / OR 连接");
  }

  parseOr(): Expr {
    let left = this.parseAnd();
    while (this.isKw(this.peek(), "or")) {
      this.next();
      left = { kind: "binary", op: "or", left, right: this.parseAnd() };
    }
    return left;
  }

  parseAnd(): Expr {
    let left = this.parseNot();
    while (this.isKw(this.peek(), "and")) {
      this.next();
      left = { kind: "binary", op: "and", left, right: this.parseNot() };
    }
    return left;
  }

  parseNot(): Expr {
    if (this.isKw(this.peek(), "not")) {
      this.next();
      return { kind: "unary", op: "not", arg: this.parseNot() };
    }
    return this.parseComparison();
  }

  parseComparison(): Expr {
    const left = this.parseAdditive();
    const t = this.peek();
    if (t.kind === "op" && COMPARISONS[t.text]) {
      this.next();
      return { kind: "binary", op: COMPARISONS[t.text]!, left, right: this.parseAdditive() };
    }
    if (this.isKw(t, "is")) {
      this.next();
      const negated = this.isKw(this.peek(), "not");
      if (negated) this.next();
      this.expectKw("null");
      return { kind: "unary", op: negated ? "is_not_null" : "is_null", arg: left };
    }
    let negated = false;
    if (
      this.isKw(t, "not") &&
      (this.isKw(this.peek(1), "in") || this.isKw(this.peek(1), "between"))
    ) {
      this.next();
      negated = true;
    }
    let node: Expr | undefined;
    if (this.isKw(this.peek(), "in")) {
      this.next();
      node = { kind: "in_set", arg: left, values: this.parseList() };
    } else if (this.isKw(this.peek(), "between")) {
      this.next();
      const low = this.parseAdditive();
      this.expectKw("and");
      const high = this.parseAdditive();
      node = {
        kind: "binary",
        op: "and",
        left: { kind: "binary", op: "gte", left, right: low },
        right: { kind: "binary", op: "lte", left: structuredClone(left), right: high },
      };
    }
    if (!node) return left;
    return negated ? { kind: "unary", op: "not", arg: node } : node;
  }

  parseList(): Expr[] {
    const open = this.peek();
    const close = this.isOp(open, "[") ? "]" : ")";
    if (!this.isOp(open, "(") && !this.isOp(open, "[")) this.unexpected(open, "「(」或「[」");
    this.next();
    if (this.isOp(this.peek(), close))
      this.fail(this.peek(), "发现 IN 列表为空", "IN 列表至少需要一个值，例如 x IN ('a', 'b')");
    const values = [this.parseOr()];
    while (this.isOp(this.peek(), ",")) {
      this.next();
      values.push(this.parseOr());
    }
    this.expectOp(close);
    return values;
  }

  /** Optional `[INTERVAL] [±]n unit` after an additive operator; `undefined` leaves the cursor. */
  tryInterval(): { amount: number; unit: TimeUnit } | undefined {
    const start = this.i;
    const interval = this.isKw(this.peek(), "interval");
    if (interval) {
      this.next();
      const t = this.peek();
      if (t.kind === "str") {
        const m = /^\s*([+-]?\d+)\s+([A-Za-z]+)\s*$/.exec(String(t.value));
        const unit = m ? normalizeUnit(m[2]!) : undefined;
        if (!m || !unit)
          this.fail(t, "的 INTERVAL 字符串不合法", "写作 INTERVAL '18 month' 或 INTERVAL 18 month");
        this.next();
        return { amount: Number(m![1]), unit: unit! };
      }
    }
    let k = 0;
    let sign = 1;
    if (this.isOp(this.peek(), "-") || this.isOp(this.peek(), "+")) {
      sign = this.peek().text === "-" ? -1 : 1;
      k = 1;
    }
    const num = this.peek(k);
    const unitTok = this.peek(k + 1);
    const unit = unitTok.kind === "ident" ? normalizeUnit(unitTok.text) : undefined;
    if (num.kind === "num" && unit && !this.isOp(this.peek(k + 2), "(")) {
      if (!Number.isInteger(num.value))
        this.fail(num, "的区间数量必须是整数", "例如 + 18 month 或 - 1 year");
      this.i += k + 2;
      return { amount: sign * (num.value as number), unit };
    }
    if (interval)
      this.fail(
        this.peek(),
        "的 INTERVAL 后缺少「数量 单位」",
        "写作 INTERVAL 1 year 或 + 18 month",
      );
    this.i = start;
    return undefined;
  }

  parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    for (;;) {
      const t = this.peek();
      if (!this.isOp(t, "+") && !this.isOp(t, "-")) return left;
      this.next();
      const interval = this.tryInterval();
      if (interval) {
        const amount = t.text === "-" ? -interval.amount : interval.amount;
        left = { kind: "time_eval", time: shiftTime(this.timeOf(left, t), amount, interval.unit) };
        continue;
      }
      left = { kind: "binary", op: t.text as "+" | "-", left, right: this.parseMultiplicative() };
    }
  }

  timeOf(e: Expr, at: Token): TimeExpr {
    if (e.kind === "col") return { kind: "event_col", column: e.name };
    if (e.kind === "time_eval") return e.time;
    if (e.kind === "date_trunc")
      return {
        kind: e.unit === "month" ? "start_of_month" : "start_of_year",
        of: this.timeOf(e.arg, at),
      };
    if (e.kind === "param") return { kind: "param_ref", param: e.name };
    if (e.kind === "lit" && typeof e.value === "string" && isDateString(e.value))
      return { kind: "literal_date", value: e.value };
    return this.fail(
      at,
      "的区间偏移作用在了非日期表达式上",
      "区间偏移（如 + 18 month）只能作用于日期列、date_trunc、时间函数、日期参数或 DATE 字面量",
    );
  }

  parseMultiplicative(): Expr {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (this.isOp(t, "*")) {
        this.next();
        left = { kind: "binary", op: "*", left, right: this.parseUnary() };
      } else if (this.isOp(t, "/")) {
        this.next();
        left = { kind: "binary", op: "safe_div", left, right: this.parseUnary() };
      } else return left;
    }
  }

  parseUnary(): Expr {
    const t = this.peek();
    if (this.isOp(t, "+")) {
      this.next();
      return this.parseUnary();
    }
    if (this.isOp(t, "-")) {
      this.next();
      const arg = this.parseUnary();
      if (arg.kind === "lit" && typeof arg.value === "number" && arg.scalar === undefined)
        return { kind: "lit", value: -arg.value };
      return { kind: "binary", op: "-", left: { kind: "lit", value: 0 }, right: arg };
    }
    return this.parsePrimary();
  }

  column(t: Token, name: string): Expr {
    if (!COLUMN_RE.test(name))
      this.fail(t, "的列名不合法", "列名必须是小写 ASCII snake_case，例如 hire_date");
    return { kind: "col", name };
  }

  parsePrimary(): Expr {
    const t = this.peek();
    if (t.kind === "num") {
      this.next();
      return { kind: "lit", value: t.value as number };
    }
    if (t.kind === "str") {
      this.next();
      const value = t.value as string;
      return isDateString(value) ? { kind: "lit", value, scalar: "date" } : { kind: "lit", value };
    }
    if (t.kind === "qident") {
      this.next();
      return this.column(t, t.value as string);
    }
    if (this.isOp(t, "(")) {
      this.next();
      const inner = this.parseOr();
      this.expectOp(")");
      return inner;
    }
    if (t.kind !== "ident") return this.unexpected(t, "列名、字面量、函数或「(」");
    const word = t.text.toLowerCase();
    const following = this.peek(1);
    if (word === "true" || word === "false") {
      this.next();
      return { kind: "lit", value: word === "true" };
    }
    if (word === "null") {
      this.next();
      return { kind: "lit", value: null };
    }
    if ((word === "date" || word === "timestamp") && following.kind === "str") {
      this.next();
      this.next();
      const value = following.value as string;
      if (word === "date" && !isDateString(value))
        this.fail(following, "的日期字面量格式不合法", "写作 DATE 'YYYY-MM-DD'");
      return { kind: "lit", value, scalar: word };
    }
    if (word === "case") return this.parseCase();
    if (word === "cast" && this.isOp(following, "(")) return this.parseCast();
    if (word === "clock") {
      this.next();
      this.optionalEmptyCall();
      return { kind: "time_eval", time: { kind: "clock" } };
    }
    if (this.isOp(following, "(")) return this.parseCall(t, word);
    if (RESERVED.has(word) && !COLUMN_KEYWORDS.has(word))
      this.fail(t, "出现了不能单独使用的关键字", `若是列名请写作 "${word}"；否则请检查表达式结构`);
    this.next();
    return this.column(t, t.text);
  }

  optionalEmptyCall(): void {
    if (this.isOp(this.peek(), "(") && this.isOp(this.peek(1), ")")) this.i += 2;
  }

  parseCase(): Expr {
    const start = this.next();
    if (!this.isKw(this.peek(), "when"))
      this.fail(
        start,
        "只支持 CASE WHEN 条件 THEN 值 形式",
        "写作 CASE WHEN x = 'a' THEN 1 ELSE 0 END",
      );
    const branches: { when: Expr; result: Expr }[] = [];
    while (this.isKw(this.peek(), "when")) {
      this.next();
      const when = this.parseOr();
      this.expectKw("then");
      branches.push({ when, result: this.parseOr() });
    }
    let otherwise: Expr | undefined;
    if (this.isKw(this.peek(), "else")) {
      this.next();
      otherwise = this.parseOr();
    }
    this.expectKw("end");
    return otherwise
      ? { kind: "case_when", branches, else: otherwise }
      : { kind: "case_when", branches };
  }

  parseCast(): Expr {
    const start = this.next();
    this.expectOp("(");
    const value = this.parseUnary();
    if (value.kind !== "lit")
      this.fail(
        start,
        "的 CAST 只能作用于字面量",
        "例如 CAST('2025' AS string)；列的类型由目录决定",
      );
    this.expectKw("as");
    const typeTok = this.next();
    const scalar =
      typeTok.kind === "ident" ? SCALAR_ALIASES[typeTok.text.toLowerCase()] : undefined;
    if (!scalar)
      this.fail(
        typeTok,
        "的 CAST 类型不受支持",
        "可用类型：string、number、boolean、date、timestamp",
      );
    this.expectOp(")");
    return { kind: "lit", value: (value as Expr & { kind: "lit" }).value, scalar: scalar! };
  }

  args(): Expr[] {
    this.expectOp("(");
    const out: Expr[] = [];
    if (this.isOp(this.peek(), ")")) {
      this.next();
      return out;
    }
    out.push(this.parseOr());
    while (this.isOp(this.peek(), ",")) {
      this.next();
      out.push(this.parseOr());
    }
    this.expectOp(")");
    return out;
  }

  arity(t: Token, name: string, args: Expr[], min: number, max = min): void {
    if (args.length < min || args.length > max)
      this.fail(
        t,
        `的函数 ${name} 参数个数不对（收到 ${args.length} 个）`,
        `${name} 需要 ${min === max ? min : `${min} 个及以上`} 个参数`,
      );
  }

  unitArg<T extends string>(allowed: readonly T[], label: string): T {
    const t = this.next();
    const raw = t.kind === "str" || t.kind === "ident" ? String(t.value ?? t.text) : "";
    const unit = normalizeUnit(raw) ?? raw.toLowerCase();
    if (!allowed.includes(unit as T))
      this.fail(t, `的${label}不合法`, `可用取值：${allowed.map((a) => `'${a}'`).join("、")}`);
    return unit as T;
  }

  parseCall(t: Token, name: string): Expr {
    this.next();
    if (TIME_FNS.has(name)) return { kind: "time_eval", time: this.parseTimeCall(t, name) };
    switch (name) {
      case "safe_div":
      case "unsafe_div": {
        const a = this.args();
        this.arity(t, name, a, 2);
        return {
          kind: "binary",
          op: name === "safe_div" ? "safe_div" : "/",
          left: a[0]!,
          right: a[1]!,
        };
      }
      case "coalesce": {
        const a = this.args();
        this.arity(t, name, a, 1, Number.POSITIVE_INFINITY);
        return { kind: "coalesce", args: a };
      }
      case "contains": {
        const a = this.args();
        this.arity(t, name, a, 2);
        return { kind: "contains", arg: a[0]!, value: a[1]! };
      }
      case "date_diff": {
        this.expectOp("(");
        const unit = this.unitArg(["day", "month", "year"] as const, "时间单位");
        this.expectOp(",");
        const from = this.parseOr();
        this.expectOp(",");
        const to = this.parseOr();
        this.expectOp(")");
        return { kind: "date_diff", unit, from, to };
      }
      case "date_trunc": {
        this.expectOp("(");
        const unit = this.unitArg(["month", "year"] as const, "截断粒度");
        this.expectOp(",");
        const arg = this.parseOr();
        this.expectOp(")");
        return { kind: "date_trunc", unit, arg };
      }
      case "extract": {
        this.expectOp("(");
        const part = this.unitArg(["year", "month"] as const, "提取部分");
        if (this.isKw(this.peek(), "from")) this.next();
        else this.expectOp(",");
        const arg = this.parseOr();
        this.expectOp(")");
        return { kind: "extract", part, arg };
      }
      case "year":
      case "month": {
        const a = this.args();
        this.arity(t, name, a, 1);
        return { kind: "extract", part: name, arg: a[0]! };
      }
      case "param":
        return { kind: "param", name: this.paramName(t) };
      case "time": {
        this.expectOp("(");
        const time = this.parseTime();
        this.expectOp(")");
        return { kind: "time_eval", time };
      }
    }
    if (AGGREGATE_FNS.has(name))
      this.fail(
        t,
        `使用了聚合函数 ${name}，行级表达式（where / derive）不能聚合`,
        `请在 aggregate 步骤的 measures 中声明，例如 { "op": "${name === "count_distinct" ? "count_distinct" : name === "mean" ? "avg" : name === "median" ? "quantile" : name}", "column": "..." }；聚合后的二次运算再用 derive`,
      );
    if (WINDOW_FNS.has(name))
      this.fail(
        t,
        `使用了窗口函数 ${name}，行级表达式（where / derive）不能开窗`,
        `请改用 window 步骤，例如 { "op": "window", "from": "...", "by": [...], "order": ["... asc"], "functions": { "prev": { "fn": "${name}", "column": "..." } } }`,
      );
    return this.fail(t, `使用了不支持的函数 ${name}`, `可用函数：${EXPR_FNS.join("、")}`);
  }

  paramName(t: Token): string {
    this.expectOp("(");
    const nameTok = this.next();
    const name =
      nameTok.kind === "str" ? String(nameTok.value) : nameTok.kind === "ident" ? nameTok.text : "";
    if (!name) this.fail(t, "的 param() 缺少参数名", "写作 param(name) 或 param('name')");
    this.expectOp(")");
    return name;
  }

  signedInt(): number {
    let sign = 1;
    if (this.isOp(this.peek(), "-") || this.isOp(this.peek(), "+")) {
      sign = this.next().text === "-" ? -1 : 1;
    }
    const t = this.next();
    if (t.kind !== "num" || !Number.isInteger(t.value)) this.unexpected(t, "整数");
    return sign * (t.value as number);
  }

  parseTimeCall(t: Token, name: string): TimeExpr {
    switch (name) {
      case "start_of_year":
      case "end_of_year":
      case "start_of_month":
      case "end_of_month": {
        this.expectOp("(");
        const of = this.parseTime();
        this.expectOp(")");
        return { kind: name, of };
      }
      case "shift":
      case "shift_event": {
        this.expectOp("(");
        const of = this.parseTime();
        this.expectOp(",");
        const amount = this.signedInt();
        this.expectOp(",");
        const unit = this.unitArg(["day", "month", "year"] as const, "时间单位");
        this.expectOp(")");
        if (name === "shift") return { kind: "shift", of, amount, unit };
        if (of.kind !== "event_col" && of.kind !== "shift_event")
          this.fail(
            t,
            "的 shift_event 只能偏移事件时间列",
            "事件时间写作 shift_event(hire_date, 18, 'month')；观察时钟请用 shift(clock, -1, 'year')",
          );
        return { kind: "shift_event", of: of as EventTimeExpr, amount, unit };
      }
      case "event_col": {
        this.expectOp("(");
        const c = this.next();
        if (c.kind !== "ident" && c.kind !== "qident" && c.kind !== "str")
          this.unexpected(c, "列名");
        this.expectOp(")");
        return { kind: "event_col", column: String(c.value ?? c.text) };
      }
      case "param":
        return { kind: "param_ref", param: this.paramName(t) };
    }
    return this.fail(
      t,
      `的时间函数 ${name} 不受支持`,
      "可用时间函数：clock、start_of_year、end_of_year、start_of_month、end_of_month、shift、shift_event、param",
    );
  }

  parseTime(): TimeExpr {
    let time = this.parseTimeAtom();
    for (;;) {
      const t = this.peek();
      if (!this.isOp(t, "+") && !this.isOp(t, "-")) return time;
      this.next();
      const interval = this.tryInterval();
      if (!interval)
        this.fail(
          t,
          "的时间偏移缺少「数量 单位」",
          "时间表达式只支持 ± 数量 单位，例如 clock - 1 year",
        );
      const amount = t.text === "-" ? -interval!.amount : interval!.amount;
      time = shiftTime(time, amount, interval!.unit);
    }
  }

  parseTimeAtom(): TimeExpr {
    const t = this.peek();
    if (t.kind === "num") {
      this.next();
      if (!Number.isInteger(t.value))
        this.fail(t, "的年份必须是整数", "例如 2025、'2025-03' 或 '2025-03-31'");
      return { kind: "literal_year", value: t.value as number };
    }
    if (t.kind === "date" || t.kind === "str") {
      this.next();
      const value = String(t.value);
      if (isDateString(value)) return { kind: "literal_date", value };
      if (MONTH_RE.test(value)) return { kind: "literal_month", value };
      if (YEAR_RE.test(value)) return { kind: "literal_year", value: Number(value) };
      return this.fail(t, "的时间字面量格式不合法", "写作 2025、'2025-03' 或 '2025-03-31'");
    }
    if (t.kind === "qident") {
      this.next();
      return { kind: "event_col", column: String(t.value) };
    }
    if (this.isOp(t, "(")) {
      this.next();
      const inner = this.parseTime();
      this.expectOp(")");
      return inner;
    }
    if (t.kind !== "ident")
      return this.unexpected(t, "时间表达式（clock、日期、事件时间列或时间函数）");
    const word = t.text.toLowerCase();
    if (word === "date" && this.peek(1).kind === "str") {
      this.next();
      const lit = this.next();
      if (!isDateString(String(lit.value)))
        this.fail(lit, "的日期字面量格式不合法", "写作 DATE 'YYYY-MM-DD'");
      return { kind: "literal_date", value: String(lit.value) };
    }
    if (word === "clock") {
      this.next();
      this.optionalEmptyCall();
      return { kind: "clock" };
    }
    if (this.isOp(this.peek(1), "(")) {
      this.next();
      return this.parseTimeCall(t, word);
    }
    if (RESERVED.has(word) && !COLUMN_KEYWORDS.has(word))
      this.fail(t, "出现了不能单独使用的关键字", `若是事件时间列请写作 "${word}"`);
    this.next();
    if (!COLUMN_RE.test(t.text))
      this.fail(t, "的事件时间列名不合法", "列名必须是小写 ASCII snake_case，例如 hire_date");
    return { kind: "event_col", column: t.text };
  }

  parseBinding(): TimeBinding {
    const t = this.peek();
    const word = t.kind === "ident" ? t.text.toLowerCase() : "";
    const usage =
      "写作 at(clock)、during(start_of_year(clock), clock)、latest_on_or_before(clock) 或 all_history";
    if (word === "all_history") {
      this.next();
      this.optionalEmptyCall();
      return { mode: "all_history" };
    }
    if (word !== "at" && word !== "during" && word !== "latest_on_or_before")
      this.fail(t, "不是合法的时间绑定", usage);
    this.next();
    this.expectOp("(");
    const first = this.parseTime();
    let binding: TimeBinding;
    if (word === "during") {
      if (!this.isOp(this.peek(), ","))
        this.fail(
          this.peek(),
          "的 during 需要起止两个时间",
          "写作 during(起点, 终点)，例如 during(2025, 2025)",
        );
      this.next();
      binding = { mode: "during", from: first, to: this.parseTime() };
    } else binding = { mode: word as "at" | "latest_on_or_before", point: first };
    this.expectOp(")");
    return binding;
  }
}

function checked<T>(schema: ZodType<T>, value: unknown, nodeId: string, src: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw syntaxError(
    nodeId,
    `表达式「${src}」语法正确但取值不合法：${issue.path.join(".") || "(root)"} ${issue.message}`,
    "请检查列名为小写 snake_case、偏移量在 ±1200 以内、年份在 1900–2200 之间",
  );
}

function requireText(src: unknown, nodeId: string, what: string): string {
  if (typeof src !== "string" || !src.trim())
    throw syntaxError(
      nodeId,
      `${what}必须是非空字符串`,
      "请传入单行 SQL 片段，例如 leave_type = 'voluntary'",
    );
  return src;
}

/** Parses a single-line SQL leaf (predicate or row formula); `/` always means `safe_div`. */
export function parseExpr(src: string, nodeId = ""): Expr {
  const text = requireText(src, nodeId, "表达式");
  const p = new Parser(text, lex(text, nodeId, false), nodeId);
  const expr = p.parseOr();
  p.expectEnd();
  return checked(ExprSchema, expr, nodeId, text);
}

export function parseTimeExpr(src: string | number, nodeId = ""): TimeExpr {
  if (typeof src === "number") {
    if (!Number.isInteger(src))
      throw syntaxError(nodeId, `时间值 ${src} 不是整数年份`, "例如 2025、'2025-03' 或 'clock'");
    return checked(TimeExprSchema, { kind: "literal_year", value: src }, nodeId, String(src));
  }
  const text = requireText(src, nodeId, "时间表达式");
  const p = new Parser(text, lex(text, nodeId, true), nodeId);
  const time = p.parseTime();
  p.expectEnd();
  return checked(TimeExprSchema, time, nodeId, text);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function coerceTime(value: unknown, nodeId: string, field: string): TimeExpr {
  if (typeof value === "string" || typeof value === "number") return parseTimeExpr(value, nodeId);
  const parsed = TimeExprSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw syntaxError(
    nodeId,
    `时间绑定的「${field}」不是合法的时间表达式`,
    "传入时间字符串（如 'start_of_year(clock)'、'2025-03'）或 TimeExpr 对象",
  );
}

/** Accepts the unified string form (`at(clock)`, `during(a, b)`, ...) or a `TimeBinding` object. */
export function parseTimeBinding(raw: unknown, nodeId = ""): TimeBinding {
  if (typeof raw === "string") {
    const text = requireText(raw, nodeId, "时间绑定");
    const p = new Parser(text, lex(text, nodeId, true), nodeId);
    const binding = p.parseBinding();
    p.expectEnd();
    return checked(TimeBindingSchema, binding, nodeId, text);
  }
  if (isRecord(raw)) {
    const field = (k: string) => coerceTime(raw[k], nodeId, k);
    let binding: TimeBinding | undefined;
    if (raw.mode === "all_history") binding = { mode: "all_history" };
    else if (raw.mode === "at" || raw.mode === "latest_on_or_before")
      binding = { mode: raw.mode, point: field("point") };
    else if (raw.mode === "during")
      binding = { mode: "during", from: field("from"), to: field("to") };
    if (binding)
      return checked(TimeBindingSchema, { ...raw, ...binding }, nodeId, JSON.stringify(raw));
  }
  throw syntaxError(
    nodeId,
    "时间绑定必须是字符串或带 mode 的对象",
    '写作 "at(clock)"、"during(start_of_year(clock), clock)"、"latest_on_or_before(clock)" 或 "all_history"',
  );
}

const PREC = { or: 1, and: 2, not: 3, cmp: 4, add: 5, mul: 6, unary: 7, primary: 8 } as const;

function formatIdent(name: string): string {
  return COLUMN_RE.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

function formatString(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "'") out += "''";
    else if (
      c === "\\" &&
      (i === value.length - 1 || value[i + 1] === "\\" || value[i + 1] === "'")
    )
      out += "\\\\";
    else out += c;
  }
  return `'${out}'`;
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) throw new TypeError(`Non-finite literal ${n}`);
  return Object.is(n, -0) ? "-0" : String(n);
}

function formatParamName(name: string): string {
  return COLUMN_RE.test(name) && !RESERVED.has(name) ? name : formatString(name);
}

function isBetween(e: Expr): e is {
  kind: "binary";
  op: "and";
  left: Expr & { kind: "binary" };
  right: Expr & { kind: "binary" };
} {
  return (
    e.kind === "binary" &&
    e.op === "and" &&
    e.left.kind === "binary" &&
    e.left.op === "gte" &&
    e.right.kind === "binary" &&
    e.right.op === "lte" &&
    JSON.stringify(e.left.left) === JSON.stringify(e.right.left)
  );
}

type ShiftTime = Extract<TimeExpr, { kind: "shift" | "shift_event" }>;

/** Shifts of an event column must stay explicit, or re-parsing would yield `shift_event`. */
function isSugarShift(t: ShiftTime): boolean {
  return t.kind === "shift_event" || (t.of.kind !== "event_col" && t.of.kind !== "shift_event");
}

function sugar(base: string, amount: number, unit: TimeUnit): string {
  return `${base} ${amount < 0 ? "-" : "+"} ${Math.abs(amount)} ${unit}`;
}

export function formatTimeExpr(t: TimeExpr): string {
  switch (t.kind) {
    case "clock":
      return "clock";
    case "start_of_year":
    case "end_of_year":
    case "start_of_month":
    case "end_of_month":
      return `${t.kind}(${formatTimeExpr(t.of)})`;
    case "shift":
    case "shift_event":
      return isSugarShift(t)
        ? sugar(formatTimeExpr(t.of), t.amount, t.unit)
        : `shift(${formatTimeExpr(t.of)}, ${t.amount}, '${t.unit}')`;
    case "event_col":
      return formatIdent(t.column);
    case "literal_date":
    case "literal_month":
      return `'${t.value}'`;
    case "literal_year":
      return String(t.value);
    case "param_ref":
      return `param(${formatParamName(t.param)})`;
  }
}

export function formatTimeBinding(binding: TimeBinding): string {
  switch (binding.mode) {
    case "all_history":
      return "all_history";
    case "at":
    case "latest_on_or_before":
      return `${binding.mode}(${formatTimeExpr(binding.point)})`;
    case "during":
      return `during(${formatTimeExpr(binding.from)}, ${formatTimeExpr(binding.to)})`;
  }
}

/** Time expression rendered where a bare identifier, string or `param()` would mean an `Expr`. */
function formatTimeInExpr(t: TimeExpr): { text: string; prec: number } {
  if ((t.kind === "shift" || t.kind === "shift_event") && isSugarShift(t)) {
    const base =
      t.of.kind === "event_col" && COLUMN_RE.test(t.of.column) && !RESERVED.has(t.of.column)
        ? t.of.column
        : formatTimeInExpr(t.of).text;
    return { text: sugar(base, t.amount, t.unit), prec: PREC.add };
  }
  switch (t.kind) {
    case "event_col":
    case "param_ref":
    case "literal_date":
    case "literal_month":
    case "literal_year":
      return { text: `time(${formatTimeExpr(t)})`, prec: PREC.primary };
    default:
      return { text: formatTimeExpr(t), prec: PREC.primary };
  }
}

const BINARY_TEXT: Partial<Record<BinaryOp, string>> = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  "+": "+",
  "-": "-",
  "*": "*",
  safe_div: "/",
};

function precOf(e: Expr): number {
  switch (e.kind) {
    case "binary":
      if (e.op === "or") return PREC.or;
      if (e.op === "and") return PREC.and;
      if (e.op === "+" || e.op === "-") return PREC.add;
      if (e.op === "*" || e.op === "safe_div") return PREC.mul;
      if (e.op === "/") return PREC.primary;
      return PREC.cmp;
    case "unary":
      return e.op === "not" && e.arg.kind !== "in_set" ? PREC.not : PREC.cmp;
    case "in_set":
      return PREC.cmp;
    case "lit":
      return typeof e.value === "number" && (e.value < 0 || Object.is(e.value, -0))
        ? PREC.unary
        : PREC.primary;
    case "time_eval":
      return formatTimeInExpr(e.time).prec;
    default:
      return PREC.primary;
  }
}

function inferredScalar(value: Expr & { kind: "lit" }): ScalarType | undefined {
  return typeof value.value === "string" && isDateString(value.value) ? "date" : undefined;
}

function formatLit(e: Expr & { kind: "lit" }): string {
  const v = e.value;
  const base =
    v === null
      ? "NULL"
      : typeof v === "boolean"
        ? v
          ? "TRUE"
          : "FALSE"
        : typeof v === "number"
          ? formatNumber(v)
          : formatString(v);
  if (e.scalar === undefined || e.scalar === inferredScalar(e))
    return e.scalar === "date" ? `DATE ${base}` : base;
  return `CAST(${base} AS ${e.scalar})`;
}

/** Inverse of `parseExpr`: `parseExpr(formatExpr(e))` reproduces `e` for every untyped-safe AST. */
export function formatExpr(expr: Expr): string {
  const f = (e: Expr, min: number): string => {
    const text = raw(e);
    return precOf(e) < min ? `(${text})` : text;
  };
  const raw = (e: Expr): string => {
    switch (e.kind) {
      case "lit":
        return formatLit(e);
      case "col":
        return formatIdent(e.name);
      case "param":
        return `param(${formatParamName(e.name)})`;
      case "binary": {
        if (e.op === "or") return `${f(e.left, PREC.or)} OR ${f(e.right, PREC.and)}`;
        if (e.op === "and") {
          if (isBetween(e))
            return `${f(e.left.left, PREC.add)} BETWEEN ${f(e.left.right, PREC.add)} AND ${f(e.right.right, PREC.add)}`;
          return `${f(e.left, PREC.and)} AND ${f(e.right, PREC.not)}`;
        }
        if (e.op === "/") return `unsafe_div(${f(e.left, 0)}, ${f(e.right, 0)})`;
        const op = BINARY_TEXT[e.op]!;
        const p = precOf(e);
        if (p === PREC.cmp) return `${f(e.left, PREC.add)} ${op} ${f(e.right, PREC.add)}`;
        return `${f(e.left, p)} ${op} ${f(e.right, p + 1)}`;
      }
      case "unary":
        if (e.op === "not")
          return e.arg.kind === "in_set"
            ? `${f(e.arg.arg, PREC.add)} NOT IN (${e.arg.values.map((v) => f(v, 0)).join(", ")})`
            : `NOT ${f(e.arg, PREC.not)}`;
        return `${f(e.arg, PREC.add)} IS ${e.op === "is_null" ? "NULL" : "NOT NULL"}`;
      case "in_set":
        return `${f(e.arg, PREC.add)} IN (${e.values.map((v) => f(v, 0)).join(", ")})`;
      case "contains":
        return `contains(${f(e.arg, 0)}, ${f(e.value, 0)})`;
      case "case_when":
        return `CASE ${e.branches.map((b) => `WHEN ${f(b.when, 0)} THEN ${f(b.result, 0)}`).join(" ")}${e.else ? ` ELSE ${f(e.else, 0)}` : ""} END`;
      case "coalesce":
        return `coalesce(${e.args.map((a) => f(a, 0)).join(", ")})`;
      case "date_diff":
        return `date_diff('${e.unit}', ${f(e.from, 0)}, ${f(e.to, 0)})`;
      case "date_trunc":
        return `date_trunc('${e.unit}', ${f(e.arg, 0)})`;
      case "extract":
        return `${e.part}(${f(e.arg, 0)})`;
      case "time_eval":
        return formatTimeInExpr(e.time).text;
    }
  };
  return f(expr, 0);
}
