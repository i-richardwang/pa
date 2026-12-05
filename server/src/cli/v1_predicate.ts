import type { WhereClause } from "@pa/semantic";

export function predicate(sql: string): WhereClause {
  const lexer =
    /\s+|\{CUBE\}\.|'(?:[^']|'')*'|[+-]?(?:\d+(?:\.\d+)?|\.\d+)|[a-z][a-z0-9_]*|<>|!=|>=|<=|[()=,><]/iy;
  const fail = (): never => {
    throw new Error(`Review custom filter SQL: ${sql}`);
  };
  const tokens: string[] = [];
  while (lexer.lastIndex < sql.length) {
    const token = lexer.exec(sql)?.[0] ?? fail();
    if (token.trim()) tokens.push(token);
  }
  let pos = 0;
  function take(s: string) {
    if (tokens[pos]?.toUpperCase() !== s) return false;
    pos++;
    return true;
  }
  function requireToken(s: string) {
    if (!take(s)) fail();
  }
  function columnName() {
    take("{CUBE}.");
    const name = tokens[pos++];
    if (!name || !/^[a-z][a-z0-9_]*$/i.test(name)) return fail();
    return name.toLowerCase();
  }
  function literal() {
    const token = tokens[pos++];
    if (token?.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (/^(true|false)$/i.test(token)) return token.toUpperCase() === "TRUE";
    const value = Number(token);
    if (!Number.isFinite(value)) return fail();
    return value;
  }
  function numeric() {
    const value = literal();
    return typeof value === "number" ? value : fail();
  }
  function atom(): WhereClause {
    if (take("(")) {
      const inner = disjunction();
      requireToken(")");
      return inner;
    }
    const column = columnName();
    if (take("IS")) {
      if (take("NOT")) {
        requireToken("NULL");
        return { column, op: "is_not_null" };
      }
      if (take("TRUE")) return { column, op: "one_of", value: [true] };
      requireToken("FALSE");
      return { column, op: "one_of", value: [false] };
    }
    if (take("BETWEEN")) {
      const min = numeric();
      requireToken("AND");
      return { column, op: "between", value: [min, numeric()] };
    }
    const excluded = (value: (string | boolean | number)[]): WhereClause => ({
      and: [
        { column, op: "is_not_null" },
        { column, op: "none_of", value },
      ],
    });
    const negated = take("NOT");
    if (negated || tokens[pos]?.toUpperCase() === "IN") {
      requireToken("IN");
      requireToken("(");
      const values = [literal()];
      while (take(",")) values.push(literal());
      requireToken(")");
      return negated ? excluded(values) : { column, op: "one_of", value: values };
    }
    if (take("=")) return { column, op: "one_of", value: [literal()] };
    if (take("<>") || take("!=")) return excluded([literal()]);
    const ops = { ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" } as const;
    const symbol = tokens[pos++];
    if (!Object.hasOwn(ops, symbol)) return fail();
    const op = ops[symbol as keyof typeof ops];
    if (op === "lte" && take("LAST_DAY")) {
      requireToken("(");
      const other_column = columnName();
      requireToken(")");
      return { column, op: "lte_month_end_col", other_column };
    }
    if (/^[a-z{]/i.test(tokens[pos] ?? "") && !/^(null|true|false)$/i.test(tokens[pos]))
      return { column, op: `${op}_col`, other_column: columnName() };
    return { column, op, value: numeric() };
  }
  function conjunction(): WhereClause {
    const and = [atom()];
    while (take("AND")) and.push(atom());
    return and.length === 1 ? and[0] : { and };
  }
  function disjunction(): WhereClause {
    const or = [conjunction()];
    while (take("OR")) or.push(conjunction());
    return or.length === 1 ? or[0] : { or };
  }
  const result = disjunction();
  return pos === tokens.length ? result : fail();
}
