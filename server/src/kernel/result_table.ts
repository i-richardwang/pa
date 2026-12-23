import {
  comparisonSides,
  escapeCsvFormula,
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

/** The comparison whose differences can stand beside the rows; a cut one would leave some blank. */
function besideRows({ comparison }: CrystalBoxPayload): QueryComparison | undefined {
  return comparison?.comparable && comparison.deltas.length > 0 && !comparison.truncated
    ? comparison
    : undefined;
}

/**
 * Finds the differences of a row under the key `alignComparison` paired it by. A row whose own key
 * is hidden, or that was paired with none, has none.
 */
function deltasByRow({ columns }: CrystalBoxPayload, { deltas }: QueryComparison) {
  const dims = columns.filter((c) => c.role === "dimension").map((c) => c.key);
  const clocked = columns.some((c) => c.role === "clock");
  const index = new Map<string, Map<string, QueryComparisonDelta>>();
  for (const delta of deltas) {
    const key = JSON.stringify([
      ...dims.map((k) => delta.key_values[k]),
      clocked && delta.clock_label,
    ]);
    const paired = index.get(key) ?? new Map<string, QueryComparisonDelta>();
    index.set(key, paired.set(delta.measure_key, delta));
  }
  return (row: KernelRow) => {
    const cells = dims.map((k) => row[k]);
    if (cells.some((cell) => !cell || cell.suppressed) || row.__clock_label?.suppressed)
      return undefined;
    return index.get(
      JSON.stringify([...cells.map((cell) => cell!.value), clocked && row.__clock_label?.value]),
    );
  };
}

/**
 * Whether the rows are held against several points. A series is, even when protection leaves the
 * differences of only one of its points.
 */
function severalReferencePoints(
  { columns, meta }: CrystalBoxPayload,
  deltas: QueryComparisonDelta[],
) {
  const points = new Set(deltas.map((d) => d.reference_clock_label));
  const series = columns.some((c) => c.role === "clock") && meta.clock_points.length > 1;
  return points.size > 1 || (series && !points.has(undefined));
}

/**
 * What a comparison adds to the rows: the reference, the difference and the relative change. A
 * rate has no relative change, since a percentage of one misleads.
 */
function comparisonColumns(
  payload: CrystalBoxPayload,
  own: readonly TableColumn[],
  comparison: QueryComparison,
) {
  const { deltas } = comparison;
  const added: AddedColumn[] = [];
  if (severalReferencePoints(payload, deltas))
    added.push({
      column: {
        key: "__reference_clock_label",
        title: "对照时点",
        scalar: "string",
        role: "clock",
      },
      read: (paired) => paired.values().next().value?.reference_clock_label,
    });

  const samples = new Map(deltas.map((d) => [d.measure_key, d]));
  const shown = own.filter((c) => samples.has(c.key));
  const measures = [
    ...shown,
    ...[...samples.values()]
      .filter((d) => !shown.some((c) => c.key === d.measure_key))
      .map((d) => ({ key: d.measure_key, title: d.measure_title, quantity: d.quantity })),
  ];
  const { reference } = comparisonSides(comparison);
  for (const { key, title, quantity } of measures) {
    const figure = { scalar: "number", role: "measure", ...(quantity && { quantity }) } as const;
    const { measure_title, reference_measure_title = measure_title } = samples.get(key)!;
    // A different measure on the other side goes by its own name.
    const against = reference_measure_title === measure_title ? title : reference_measure_title;
    added.push(
      {
        column: {
          key: `${key}__reference`,
          title: `${against}（${reference}）`,
          ...figure,
        },
        read: (paired) => paired.get(key)?.reference_value,
      },
      {
        column: { key: `${key}__delta`, title: `${title} 差值`, ...figure },
        read: (paired) => tidy(paired.get(key)?.diff),
      },
    );
    if (quantity !== "rate")
      added.push({
        column: {
          key: `${key}__pct_change`,
          title: `${title} 变化率`,
          ...figure,
          quantity: "rate",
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
  const own = payload.columns.map(({ suppressible: _, ...column }): TableColumn => {
    const { key, title } = column;
    return {
      ...column,
      title: claim(titles, title, (nth) => `${title}（${key}${nth > 2 ? ` ${nth}` : ""}）`),
    };
  });
  const comparison = besideRows(payload);
  if (!comparison) return { columns: own, rows: payload.rows };

  const keys = new Set(own.map((c) => c.key));
  const added = comparisonColumns(payload, own, comparison).map(({ column, read }) => {
    const { key, title } = column;
    return {
      column: {
        ...column,
        key: claim(keys, key, (nth) => `${key}_${nth}`),
        title: claim(titles, title, (nth) => `${title}（${nth}）`),
      },
      read,
    };
  });
  const pairedWith = deltasByRow(payload, comparison);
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
