import {
  comparisonPair,
  contextualTitle,
  comparisonSides,
  currentColumns,
  deltasByRow,
  escapeCsvFormula,
  isPercent,
  periodText,
  rawMeasureTitle,
  type CrystalBoxPayload,
  type KernelRow,
  type OutputColumn,
  type QueryComparison,
  type QueryComparisonDelta,
} from "@pa/kernel/protocol";

/** A column of a projected table, as a file or a model names it. */
export type TableColumn = Omit<OutputColumn, "suppressible">;

/** A card as one rectangular table: its own rows, each with the reference it was compared with. */
export interface ResultTable {
  columns: TableColumn[];
  rows: KernelRow[];
}

/** A figure without the binary tail of the arithmetic behind it. */
export const compactNumber = (value: number) =>
  Number.isInteger(value) ? value : Number(value.toPrecision(12));

type PairedDeltas = ReadonlyMap<string, QueryComparisonDelta>;
type AddedColumn = {
  column: TableColumn;
  read: (paired: PairedDeltas) => string | number | null | undefined;
};

/** `name`, or the first of its `alternatives` still free; the one chosen is taken from then on. */
function claim(taken: Set<string>, name: string, alternative: (nth: number) => string): string {
  let free = name;
  // Compared as a file writes them: `=x` and `'=x` are one header there.
  for (let nth = 2; taken.has(escapeCsvFormula(free)); nth++) free = alternative(nth);
  taken.add(escapeCsvFormula(free));
  return free;
}

/**
 * What a comparison adds to the rows: the reference, the difference and the relative change. A
 * percentage has no relative change, since a percentage of one misleads.
 */
function comparisonColumns(
  payload: CrystalBoxPayload,
  own: readonly TableColumn[],
  comparison: QueryComparison,
) {
  const added: AddedColumn[] = [];
  if (own.some((c) => c.role === "clock") && payload.meta.clock_points.length > 1)
    added.push({
      column: {
        key: "__reference_clock_label",
        title: "对照时点",
        scalar: "string",
        role: "clock",
      },
      read: (paired) => paired.values().next().value?.reference_clock_label,
    });

  const reference =
    comparison.kind === "baseline" || comparison.labels_by_measure
      ? comparisonSides(comparison).reference
      : periodText(comparison.reference_label);
  for (const { key, title, quantity, value_unit } of own) {
    const pair = comparisonPair(comparison, key);
    if (!pair) continue;
    const figure = {
      scalar: "number",
      role: "measure",
      ...(quantity && { quantity }),
      ...(value_unit && { value_unit }),
    } as const;
    added.push(
      {
        column: {
          key: `${key}__reference`,
          title: `${pair.reference.title}（${reference}）`,
          ...figure,
        },
        read: (paired) => paired.get(key)?.reference_value,
      },
      {
        column: { key: `${key}__delta`, title: `${title} 差值`, ...figure },
        read: (paired) => tidy(paired.get(key)?.diff),
      },
    );
    if (!isPercent(figure))
      added.push({
        column: {
          key: `${key}__pct_change`,
          title: `${title} 变化率`,
          role: "measure",
          scalar: "number",
          quantity: "rate",
          value_unit: "percent",
        },
        read: (paired) => tidy(paired.get(key)?.pct_change),
      });
  }
  return added;
}
const tidy = (value: number | null | undefined) => (value == null ? null : compactNumber(value));

/**
 * The one table every reader of raw rows gets: a CSV file, an export's column list and a model.
 * A comparison stands beside the rows it belongs to. The overall row and groups only the reference
 * holds stay out: neither is a row of the result. Keys and titles are distinct, in a
 * file too, so no reader has to rename a column.
 */
export function projectResultTable(payload: CrystalBoxPayload): ResultTable {
  const titles = new Set<string>();
  const current = currentColumns(payload);
  const own = current.map(({ suppressible: _, ...column }): TableColumn => {
    const { key } = column;
    const title = rawMeasureTitle({ ...column, title: contextualTitle(payload, column) });
    return {
      ...column,
      title: claim(titles, title, (nth) => `${title}（${key}${nth > 2 ? ` ${nth}` : ""}）`),
    };
  });
  const { comparison } = payload;
  if (!comparison?.measure_pairs.length) return { columns: own, rows: payload.rows };

  const keys = new Set(own.map((c) => c.key));
  const added = comparisonColumns(payload, current, comparison).map(({ column, read }) => {
    const { key } = column;
    const title = rawMeasureTitle(column);
    return {
      column: {
        ...column,
        key: claim(keys, key, (nth) => `${key}_${nth}`),
        title: claim(titles, title, (nth) => `${title}（${nth}）`),
      },
      read,
    };
  });
  const pairedWith = deltasByRow(payload);
  const unpaired: PairedDeltas = new Map();
  return {
    columns: [...own, ...added.map(({ column }) => column)],
    rows: payload.rows.map((row) => {
      const paired = pairedWith(row) ?? unpaired;
      return {
        ...row,
        ...Object.fromEntries(
          added.map(({ column, read }) => [column.key, { value: read(paired) ?? null }]),
        ),
      };
    }),
  };
}
