import { expect } from "bun:test";
import {
  coerceSafeScalar,
  quoteIdent,
  executeUnit,
  type ExecuteInput,
  KernelError,
  metricSqlText,
  MetricSqlSchema,
  renderMetricSql,
  typeCheck,
} from "../src/index.ts";

export async function logicalViews({
  instance,
  catalog,
}: Pick<ExecuteInput, "instance" | "catalog">) {
  const conn = await instance.connect();
  try {
    for (const source of Object.values(catalog.sources))
      await conn.run(
        `CREATE VIEW ${quoteIdent(source.id)} AS SELECT * FROM read_parquet('${source.table_ref.replaceAll("'", "''")}')`,
      );
  } finally {
    conn.closeSync();
  }
}

export async function compareSql(input: ExecuteInput) {
  const check = typeCheck(input);
  if (!check.ok) throw new KernelError(check.diagnostics);
  const g = check.checked;
  for (const { type } of g.nodes) {
    const flags = type.layer === "cohort" ? type.suppression_flags : [];
    for (const column of Object.values(type.columns))
      for (const flag of column.suppression_flags ?? []) expect(flags).toContain(flag);
  }
  const point = g.clock.points[0]!;
  expect(g.clock.points).toHaveLength(1);
  const sql = metricSqlText(
    MetricSqlSchema.parse(renderMetricSql(g, { point, canOpenMetric: () => true })),
  );
  expect(sql).not.toMatch(
    /\bQUALIFY\b|\bEXCLUDE\s*\(|\bFILTER\s*\(WHERE|\bto_months\(|SELECT\s+(?:s\.)?\*|\.parquet|sha256\(/i,
  );
  const result = await executeUnit(input);
  if (!result.ok) throw new KernelError(result.diagnostics);
  const { columns, rows } = result.result;
  const conn = await input.instance.connect();
  try {
    const actual = await conn.runAndReadAll(sql);
    expect(actual.columnNames()).toEqual(columns.map((c) => c.key));
    const values = actual.getRowsJson();
    expect(values).toHaveLength(rows.length);
    for (const [i, row] of values.entries())
      for (const [j, col] of columns.entries()) {
        const got = coerceSafeScalar(row[j], col.scalar);
        const expected = rows[i]![col.key]!.value;
        if (
          typeof expected === "number" &&
          !Number.isInteger(expected) &&
          typeof got === "number"
        ) {
          expect(Math.abs(got - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
        } else expect(got).toEqual(expected);
      }
    return { sql, rows };
  } catch (error) {
    throw new Error(`${input.unit.id} · ${point.label} · ${g.group_by.join(", ")}\n${sql}`, {
      cause: error,
    });
  } finally {
    conn.closeSync();
  }
}
