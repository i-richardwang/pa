import { type CrystalBoxPayload, isCodeColumnFor, type OutputColumn } from "@pa/kernel/protocol";

export interface TableColumn {
  column: OutputColumn;
  /** Another column names the same groups in words, so this one is only their code. */
  code: boolean;
}

/**
 * The columns of a table in reading order: as the result has them, except that a code follows the
 * name it stands for.
 */
export function tableColumns(payload: CrystalBoxPayload): TableColumn[] {
  const dims = payload.columns.filter((c) => c.role === "dimension" && c.scalar === "string");
  const names = new Map<OutputColumn, OutputColumn>();
  for (const dim of dims) {
    const name = dims.find((other) => other !== dim && isCodeColumnFor(payload.rows, dim, other));
    if (name) names.set(dim, name);
  }
  return payload.columns
    .filter((column) => !names.has(column))
    .flatMap((column) => [
      { column, code: false },
      ...dims
        .filter((dim) => names.get(dim) === column)
        .map((dim) => ({ column: dim, code: true })),
    ]);
}
