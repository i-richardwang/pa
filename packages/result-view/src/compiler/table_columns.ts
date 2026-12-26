import { type ResultTable, isCodeColumnFor, type OutputColumn } from "@pa/kernel/protocol";

export interface TableColumn {
  column: OutputColumn;
  /** Another column names the same groups in words, so this one is only their code. */
  code: boolean;
}

/**
 * The columns of a table in reading order: as the result has them, except that a code follows the
 * name it stands for.
 */
export function tableColumns(
  { columns, rows }: Pick<ResultTable, "columns" | "rows">,
  sources: readonly OutputColumn[] = [],
): TableColumn[] {
  // Keep the admitted measure names for interactive headers. Projected titles
  // describe whole columns in flattened output.
  const byKey = new Map(sources.map((column) => [column.key, column]));
  const displayed = columns.map(
    (column) => byKey.get(column.key) ?? { ...column, suppressible: true },
  );
  const dims = displayed.filter((c) => c.role === "dimension" && c.scalar === "string");
  const names = new Map<OutputColumn, OutputColumn>();
  for (const dim of dims) {
    const name = dims.find((other) => other !== dim && isCodeColumnFor(rows, dim, other));
    if (name) names.set(dim, name);
  }
  return displayed
    .filter((column) => !names.has(column))
    .flatMap((column) => [
      { column, code: false },
      ...dims
        .filter((dim) => names.get(dim) === column)
        .map((dim) => ({ column: dim, code: true })),
    ]);
}
