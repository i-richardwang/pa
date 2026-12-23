/** A place in Markdown source to decorate: a range, or, when empty, a point between characters. */
export interface MarkRange {
  start: number;
  end: number;
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hName: string; hProperties: Record<string, unknown> };
}

type Span = { from: number; to: number };
/** A node that shows characters of the source, and where marks beside it go. */
interface Leaf extends Span {
  node: MdNode;
  /** Source offset of each character of a text node and of its end; absent when they do not align. */
  offsets?: number[];
  /** The link around it, inside which nothing else may be clickable. */
  link?: MdNode;
}

const LEAVES = new Set(["text", "inlineCode", "code"]);

const spanOf = ({ position }: MdNode): Span | undefined =>
  position?.start.offset !== undefined && position.end.offset !== undefined
    ? { from: position.start.offset, to: position.end.offset }
    : undefined;

/**
 * Where each character of a text node stands in its source, which also holds backslash escapes and
 * the indentation and quote markers of continued lines.
 */
function alignText(value: string, source: string, from: number): number[] | undefined {
  const offsets: number[] = [];
  let at = 0;
  for (const char of value.split("")) {
    if (source[at] !== char) {
      const skipped = /^(?:\\(?=[^\w\s])|[ \t>]+)/.exec(source.slice(at))?.[0].length ?? 0;
      if (skipped && source[at + skipped] === char) at += skipped;
      else return undefined;
    }
    offsets.push(from + at);
    at += 1;
  }
  return [...offsets, from + at];
}

function leavesOf(root: MdNode, source: string): Leaf[] {
  const leaves: Leaf[] = [];
  const visit = (node: MdNode, around: Span, link?: MdNode) => {
    const own = spanOf(node);
    const span = own ?? around;
    if (LEAVES.has(node.type))
      leaves.push({
        node,
        ...span,
        link,
        ...(own &&
          node.type === "text" && {
            offsets: alignText(node.value ?? "", source.slice(own.from, own.to), own.from),
          }),
      });
    for (const child of node.children ?? [])
      visit(child, span, link ?? (node.type === "link" ? node : undefined));
  };
  visit(root, { from: 0, to: source.length });
  return leaves;
}

/** The marks a node takes: inside its text at `start`/`end`, around the whole of it, or after it. */
interface Placement {
  inside: { mark: number; start: number; end: number }[];
  around?: number;
  after: number[];
}

/**
 * Remark plugin that wraps ranges of the source in, and puts points as, `span` elements carrying
 * `data-mark`, the index of their mark. Only parsed text is touched, so a mark can neither open nor
 * break Markdown syntax. A range the rendered text does not show as one piece is left unmarked; a
 * point always lands, at the latest after the text it follows. `reword` rephrases the text between
 * marks, code excepted.
 */
export function remarkMarks({
  marks,
  source,
  reword = (text) => text,
}: {
  marks: readonly MarkRange[];
  source: string;
  reword?: (text: string) => string;
}) {
  return (root: MdNode): void => {
    const leaves = leavesOf(root, source);
    const placements = new Map<MdNode, Placement>();
    const at = (node: MdNode): Placement => {
      const known = placements.get(node) ?? { inside: [], after: [] };
      placements.set(node, known);
      return known;
    };
    const unplaced: number[] = [];

    marks.forEach(({ start, end }, mark) => {
      if (start < end) {
        const leaf = leaves.find((l) => l.from <= start && end <= l.to);
        if (!leaf || leaf.link) return;
        if (leaf.node.type === "inlineCode") at(leaf.node).around ??= mark;
        const [first, last] = [
          leaf.offsets?.indexOf(start) ?? -1,
          leaf.offsets?.indexOf(end) ?? -1,
        ];
        if (first >= 0 && last > first)
          at(leaf.node).inside.push({ mark, start: first, end: last });
        return;
      }
      const leaf = leaves.findLast((l) => l.from < start) ?? leaves[0];
      if (!leaf) unplaced.push(mark);
      else if (leaf.link) at(leaf.link).after.push(mark);
      else if (leaf.node.type !== "text") at(leaf.node).after.push(mark);
      else {
        const length = leaf.node.value?.length ?? 0;
        const index = leaf.offsets?.findIndex((offset) => offset >= start) ?? -1;
        const point = index < 0 ? length : index;
        at(leaf.node).inside.push({ mark, start: point, end: point });
      }
    });

    const rebuild = (node: MdNode): MdNode[] => {
      if (node.children) node.children = node.children.flatMap(rebuild);
      const { inside, around, after } = placements.get(node) ?? { inside: [], after: [] };
      if (node.type === "text" && !inside.length) node.value = reword(node.value ?? "");
      const shown = inside.length
        ? keepTogether(splitText(node.value ?? "", inside, reword))
        : [around === undefined ? node : markNode(around, [node])];
      return [...shown, ...after.map((mark) => markNode(mark, []))];
    };
    rebuild(root);
    if (unplaced.length)
      root.children?.push({ type: "paragraph", children: unplaced.map((m) => markNode(m, [])) });
  };
}

const markNode = (mark: number, children: MdNode[]): MdNode => ({
  type: "mark",
  data: { hName: "span", hProperties: { dataMark: mark } },
  children,
});

/** `value` with its marks in place; a point falling inside a range moves to the end of it. */
function splitText(
  value: string,
  marks: Placement["inside"],
  reword: (text: string) => string,
): MdNode[] {
  const nodes: MdNode[] = [];
  const text = (from: number, to: number): MdNode[] =>
    from < to ? [{ type: "text", value: reword(value.slice(from, to)) }] : [];
  let done = 0;
  const ranges = marks.filter((m) => m.start < m.end).sort((a, b) => a.start - b.start);
  const points = marks
    .filter((m) => m.start === m.end)
    .map((m) => ({
      ...m,
      start: ranges.find((r) => r.start < m.start && m.start < r.end)?.end ?? m.start,
    }));
  const ordered = [...ranges, ...points.map((point) => ({ ...point, end: point.start }))].sort(
    (a, b) => a.end - b.end || a.start - b.start,
  );
  for (const { mark, start, end } of ordered) {
    if (start < done) continue;
    nodes.push(...text(done, start), markNode(mark, text(start, end)));
    done = end;
  }
  return [...nodes, ...text(done, value.length)];
}

const textNode = (value: string): MdNode => ({ type: "text", value });

/** Punctuation that must not end a line, and punctuation that must not begin one. */
const OPENING = /[（(「『“‘《【〈［±+\-−≈~<>≤≥]+$/;
const CLOSING = /^[，。、；：？！…,.;:?!）)」』”’》】〉］]+/;
/** What a point refers to ends right before it, so it stays with the last of it. */
const LAST_CHARACTER = /\S\s*$/u;

/**
 * Holds each mark on one line with the punctuation it touches. A mark is likely to be rendered as a
 * control, beside which a browser breaks lines without regard to punctuation.
 */
function keepTogether(nodes: MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  /** The piece still open at its end; only a point goes past the punctuation that closes it. */
  let piece: MdNode[] | undefined;
  for (const node of nodes) {
    const isPoint = node.children?.length === 0;
    if (node.type === "text") {
      const value = node.value ?? "";
      const held = piece ? (CLOSING.exec(value)?.[0] ?? "") : "";
      if (held) piece?.push(textNode(held));
      if (held.length === value.length) continue;
      out.push(textNode(value.slice(held.length)));
      piece = undefined;
    } else if (piece && (isPoint || piece.at(-1)?.type !== "text")) piece.push(node);
    else {
      const before = out.at(-1)?.type === "text" ? out.pop()?.value : undefined;
      const held = (before && (isPoint ? LAST_CHARACTER : OPENING).exec(before)?.[0]) || "";
      if (before && before.length > held.length)
        out.push(textNode(before.slice(0, before.length - held.length)));
      piece = held ? [textNode(held), node] : [node];
      out.push({
        type: "mark",
        data: { hName: "span", hProperties: { dataKeep: true } },
        children: piece,
      });
    }
  }
  return out.flatMap((node) =>
    node.type !== "text" && node.children?.length === 1 ? node.children : [node],
  );
}
