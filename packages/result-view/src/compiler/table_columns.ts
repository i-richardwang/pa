import type { CrystalBoxPayload, OutputColumn } from "@pa/kernel/protocol";

export interface TableColumn {
  column: OutputColumn;
  /** Another column names the same groups in words, so this one is only their code. */
  code: boolean;
}

/** Printable ASCII without spaces: what identifiers are written in, and names seldom are. */
const CODE = /^[!-~]+$/;

/** Whether `code` spells, one for one, the groups `name` puts in words. */
function codes(payload: CrystalBoxPayload, code: OutputColumn, name: OutputColumn): boolean {
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  let worded = false;
  for (const row of payload.rows) {
    const [from, to] = [row[code.key], row[name.key]];
    if (from?.suppressed || to?.suppressed) return false;
    const [key, words] = [from?.value, to?.value];
    if (typeof key !== "string" || typeof words !== "string" || !CODE.test(key)) return false;
    if ((byCode.get(key) ?? words) !== words || (byName.get(words) ?? key) !== key) return false;
    byCode.set(key, words);
    byName.set(words, key);
    worded ||= !CODE.test(words);
  }
  return worded;
}

/**
 * The columns of a table in reading order: as the result has them, except that a code follows the
 * name it stands for.
 */
export function tableColumns(payload: CrystalBoxPayload): TableColumn[] {
  const dims = payload.columns.filter((c) => c.role === "dimension" && c.scalar === "string");
  const names = new Map<OutputColumn, OutputColumn>();
  for (const dim of dims) {
    const name = dims.find((other) => other !== dim && codes(payload, dim, other));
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
