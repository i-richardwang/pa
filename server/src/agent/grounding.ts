import type { AttributionPayload, QuantityKind, Scalar } from "@pa/kernel/protocol";
import type {
  BriefBlock,
  CitationSpan,
  EvidenceCell,
  VerifiedNumberSpan,
} from "../protocol/agent.ts";

/** A card as the model saw it: the only figures its prose can have taken from the card. */
export interface EvidenceTable {
  columns: readonly {
    key: string;
    title: string;
    scalar: string;
    role: "clock" | "dimension" | "measure";
    quantity?: QuantityKind;
  }[];
  rows: readonly Readonly<Record<string, Scalar>>[];
  overall_row?: Readonly<Record<string, Scalar>>;
  total_rows: number;
  comparison?: {
    deltas: readonly EvidenceDelta[];
    overall_delta?: readonly EvidenceDelta[];
  };
}

type Evidence = EvidenceTable | AttributionPayload;

interface EvidenceDelta {
  key_values: Readonly<Record<string, Scalar>>;
  clock_label?: string;
  measure_key: string;
  quantity?: QuantityKind;
  reference_value: number;
  diff: number;
  pct_change: number | null;
}

/** One figure of a card. Without a `cell` it describes the card as a whole. */
interface Figure {
  value: number;
  /**
   * A ratio reads as a percentage; a difference of ratios, as percentage points. A measure whose
   * quantity nobody declared may be either a ratio or a plain amount.
   */
  kind: "ratio" | "points" | "plain" | "undeclared";
  cell?: EvidenceCell;
}

const kindOf = (quantity?: QuantityKind): Figure["kind"] =>
  quantity === undefined ? "undeclared" : quantity === "rate" ? "ratio" : "plain";
const differenceOf = (kind: Figure["kind"]): Figure["kind"] => (kind === "ratio" ? "points" : kind);

/** Every total, slice and effect of an attribution. */
function attributedFigures(payload: AttributionPayload): Figure[] {
  const own = kindOf(payload.measure.quantity);
  const moved = differenceOf(own);
  // What a slice adds to a ratio is itself written either as a percentage or as points.
  const part = payload.mode === "structure" && own === "ratio" ? "undeclared" : moved;
  const figures: Figure[] = [];
  const read = (kind: Figure["kind"], ...values: (number | null | undefined)[]) => {
    for (const value of values) if (value != null) figures.push({ value, kind });
  };
  read(own, payload.current_total, payload.reference_total);
  read(moved, payload.delta);
  for (const dimension of payload.dimensions) {
    if (dimension.status !== "explained") continue;
    read(dimension.signal?.kind === "concentration" ? "ratio" : moved, dimension.signal?.value);
    read("plain", dimension.total_slices);
    for (const slice of dimension.slices) {
      read(own, slice.current, slice.reference);
      read(moved, slice.delta, slice.rate_effect, slice.mix_effect, slice.deviation);
      read(part, slice.contribution);
      read("ratio", slice.share, slice.weight, slice.reference_weight);
    }
  }
  return figures;
}

function figuresOf(evidence: Evidence): Figure[] {
  if ("measure" in evidence) return attributedFigures(evidence);
  const table = evidence;
  const measures = table.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  const quantities = new Map(measures.map((c) => [c.key, c.quantity]));
  const figures: Figure[] = [{ value: table.total_rows, kind: "plain" }];
  const read = (row: Readonly<Record<string, Scalar>>, row_index?: number) => {
    for (const { key } of measures) {
      const value = row[key];
      if (typeof value === "number")
        figures.push({
          value,
          kind: kindOf(quantities.get(key)),
          cell: { ...(row_index !== undefined && { row_index }), col_key: key },
        });
    }
  };
  table.rows.forEach(read);
  if (table.overall_row) read(table.overall_row);
  const compare = (delta: EvidenceDelta, row_index?: number) => {
    const at = {
      ...(row_index !== undefined && { row_index }),
      col_key: delta.measure_key,
    };
    const kind = kindOf(delta.quantity ?? quantities.get(delta.measure_key));
    figures.push(
      {
        value: delta.reference_value,
        kind,
        cell: { ...at, comparison: "reference_value" },
      },
      {
        value: delta.diff,
        kind: differenceOf(kind),
        cell: { ...at, comparison: "diff" },
      },
    );
    if (delta.pct_change !== null)
      figures.push({
        value: delta.pct_change,
        kind: "ratio",
        cell: { ...at, comparison: "pct_change" },
      });
  };
  const clock = table.columns.find((c) => c.role === "clock")?.key;
  for (const delta of table.comparison?.deltas ?? []) {
    const index = table.rows.findIndex(
      (row) =>
        Object.entries(delta.key_values).every(([key, value]) => row[key] === value) &&
        (clock === undefined ||
          delta.clock_label === undefined ||
          row[clock] === delta.clock_label),
    );
    compare(delta, index < 0 ? undefined : index);
  }
  for (const delta of table.comparison?.overall_delta ?? []) compare(delta);
  return figures;
}

interface StatedNumber {
  start: number;
  end: number;
  value: number;
  sign: "" | "+" | "-";
  /** Multiplies a figure of each kind into the unit the number is written in; absent if none can be. */
  scale: { [K in Figure["kind"]]?: number };
  tolerance: number;
  /** Precise enough that matching nothing is worth telling the reader. */
  notable: boolean;
}

const UNITS: Record<string, StatedNumber["scale"]> = {
  "%": { ratio: 100, undeclared: 100 },
  "‰": { ratio: 1000, undeclared: 1000 },
  个百分点: { points: 100, undeclared: 100 },
  百分点: { points: 100, undeclared: 100 },
  pp: { points: 100, undeclared: 100 },
  万亿: { plain: 1e-12, undeclared: 1e-12 },
  亿: { plain: 1e-8, undeclared: 1e-8 },
  万: { plain: 1e-4, undeclared: 1e-4 },
};
const AS_WRITTEN = { ratio: 1, points: 1, plain: 1, undeclared: 1 };
const NUMBER =
  /([+\-−])?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(%|‰|个?百分点|pp(?![a-z])|万亿|亿|万))?/gi;
/** Text whose digits state no figure: code, links, dates, times, list numbers and identifiers. */
const NOT_FIGURES = [
  /```[\s\S]*?(?:```|$)/g,
  /`[^`\n]*`/g,
  /\]\([^)\n]*\)/g,
  /https?:\/\/\S+/g,
  /(?:19|20)\d{2}\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2}(?:\s*[日号])?)?(?:\s*月)?(?![\d%])/g,
  /(?:19|20)\d{2}\s*年(?:度|底|初|末)?/g,
  /\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?/g,
  /\d{1,2}\s*[日号](?![\d])/g,
  /\d{1,2}:\d{2}(?::\d{2})?/g,
  /^[ \t]*\d+[.)、](?=\s)/gm,
  /[A-Za-z_@#][\w@#-]*\d[\w.@-]*/g,
];
const YEAR = /^(?:19|20)\d{2}$/;
const APPROXIMATE = /(?:约|近|大约|约为|接近|将近|超过|超|逾|不足|不到)\s*$/;
/** A small count before one of these is a span or a rank, never a measured figure. */
const SPAN_UNIT =
  /^\s*(?:个?(?:月|季度|年|周|星期|小时|分钟|维度|指标|步|点)|天|期|倍|成|级|档|类|项|种|条)/;
const COUNT_UNIT = /^\s*(?:人次|人|名|位|个|件|份|岗|家|次)/;
const RANK_PREFIX = /(?:前|后|第|近|最近|过去|连续|未来|Top|TOP)\s*$/;

/** `text` in compatibility form, with the offset each of its characters came from. */
function normalized(text: string): { text: string; origin: number[] } {
  let out = "";
  const origin: number[] = [];
  let at = 0;
  for (const char of text) {
    // A full-width comma separates clauses; in ASCII it would read as a thousands separator.
    const form = char === "，" ? char : char.normalize("NFKC");
    out += form;
    for (let i = 0; i < form.length; i++) origin.push(at);
    at += char.length;
  }
  origin.push(at);
  return { text: out, origin };
}

function statedNumbers(markdown: string): StatedNumber[] {
  const { text, origin } = normalized(markdown);
  let figures = text;
  for (const pattern of NOT_FIGURES)
    figures = figures.replace(pattern, (match) => " ".repeat(match.length));
  const found: StatedNumber[] = [];
  for (const match of figures.matchAll(NUMBER)) {
    const [written, sign = "", integer = "", fraction = "", unit] = match;
    const start = match.index;
    const end = start + written.length;
    const before = figures.slice(Math.max(0, start - 6), start);
    // A dash after a digit joins a range, and a digit run cut from a longer token is not a number.
    const signed = sign && !/[\d%]\s*$/.test(before);
    if (!sign && /[\w.]$/.test(before)) continue;
    const after = figures.slice(end, end + 6);
    const digits = integer.replaceAll(",", "");
    const small = !fraction && !unit && digits.length <= 2;
    if (small && (RANK_PREFIX.test(before) || SPAN_UNIT.test(after) || !COUNT_UNIT.test(after)))
      continue;
    if (!fraction && !unit && YEAR.test(integer) && !COUNT_UNIT.test(after)) continue;
    const step = 10 ** -Math.max(fraction.length - 1, 0);
    const from = signed ? start : start + sign.length;
    found.push({
      start: origin[from]!,
      end: origin[end]!,
      value: Number(digits + fraction),
      sign: !signed ? "" : sign === "+" ? "+" : "-",
      scale: UNITS[unit?.toLowerCase() ?? ""] ?? AS_WRITTEN,
      tolerance: APPROXIMATE.test(before) ? step : step / 2,
      notable: Boolean(fraction) || digits.length >= 3 || /[%‰]|百分点|pp/i.test(unit ?? ""),
    });
  }
  return found;
}

/** An unsigned number may state the size of a negative change, as in “下降 3.2%”. */
function states(number: StatedNumber, { value, kind }: Figure): boolean {
  const scale = number.scale[kind];
  if (scale === undefined) return false;
  const scaled = value * scale;
  const stated = number.sign === "-" ? -number.value : number.value;
  const measured = number.sign ? scaled : Math.abs(scaled);
  // Half a step is itself representable only approximately in binary.
  return Math.abs(measured - stated) <= number.tolerance + 1e-9 * Math.max(1, Math.abs(measured));
}

/** The evidence a number most likely cites: the next citation on its line, else the one before. */
function nearest(
  markdown: string,
  { start, end }: StatedNumber,
  citations: readonly CitationSpan[],
): string | undefined {
  const lineEnd = markdown.indexOf("\n", end);
  const next = citations.find((c) => c.offset >= end && (lineEnd < 0 || c.offset <= lineEnd));
  return (next ?? citations.findLast((c) => c.offset <= start))?.evidence_id;
}

/**
 * Checks every figure the prose of a brief states against the evidence of its turn. One that a
 * single figure of the nearest cited card states is bound to that cell; one that evidence states
 * in some other way is bound to the card.
 */
export function verifyNumbers(
  blocks: readonly BriefBlock[],
  evidence: ReadonlyMap<string, Evidence>,
): BriefBlock[] {
  const figures = new Map([...evidence].map(([id, card]) => [id, figuresOf(card)]));
  const exhibits = (from: readonly BriefBlock[]) =>
    from.flatMap((b) => (b.kind === "exhibit" ? [b.evidence_id] : []));
  return blocks.map((block, index) => {
    if (block.kind !== "prose") return block;
    const beside = exhibits(blocks.slice(index))[0] ?? exhibits(blocks.slice(0, index)).at(-1);
    const numbers = statedNumbers(block.markdown).flatMap<VerifiedNumberSpan>((number) => {
      const { start, end } = number;
      const cited = nearest(block.markdown, number, block.citations) ?? beside;
      const matches = (id: string) => (figures.get(id) ?? []).filter((f) => states(number, f));
      const near = cited ? matches(cited) : [];
      if (cited && near.length) {
        const cell = near.length === 1 ? near[0]!.cell : undefined;
        return [{ start, end, status: "verified", evidence_id: cited, ...(cell && { cell }) }];
      }
      const other = [...figures.keys()].find((id) => id !== cited && matches(id).length > 0);
      if (other) return [{ start, end, status: "verified", evidence_id: other }];
      return number.notable ? [{ start, end, status: "unverified" }] : [];
    });
    return { ...block, numbers };
  });
}
