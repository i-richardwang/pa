import type { BriefBlock, CitationSpan } from "../protocol/agent.ts";

/** `[E1]` to `[E999]`: six characters at most, which bounds what a stream holds back. */
const MARKER = /\[(E\d{1,3})\]/g;
const MARKER_LINE = /^\s*(?:\[E\d{1,3}\]\s*)+$/;
const MARKER_START = /\[(?:E\d{0,3})?$/;

/** Takes evidence markers out of text as it streams. */
export class MarkerFilter {
  private held = "";

  push(delta: string): string {
    const text = (this.held + delta).replace(MARKER, "");
    const start = text.search(MARKER_START);
    this.held = start < 0 ? "" : text.slice(start);
    return start < 0 ? text : text.slice(0, start);
  }

  flush(): string {
    const rest = this.held;
    this.held = "";
    return rest;
  }
}

/** A block as a turn stores it: prose is a range of the turn's content, never a second copy. */
export type StoredBlock =
  | { kind: "prose"; start: number; end: number; citations: CitationSpan[] }
  | Exclude<BriefBlock, { kind: "prose" }>;

export interface Brief {
  content: string;
  blocks: StoredBlock[];
}

/**
 * Turns the text of a closing step into its brief. A marker alone on its line shows that card, once
 * in a brief; any other marker cites in place, and one naming no `known` evidence is dropped. Text
 * that cites nothing shows `fallback`.
 */
export function composeBrief(
  text: string,
  known: (evidenceId: string) => boolean,
  fallback?: string,
): Brief {
  const blocks: StoredBlock[] = [];
  const exhibited = new Set<string>();
  let content = "";
  let lines: string[] = [];
  let length = 0;
  let citations: CitationSpan[] = [];

  const close = () => {
    const raw = lines.join("\n");
    const lead = /^(?:[ \t]*\n)*/.exec(raw)![0].length;
    const markdown = raw.slice(lead).trimEnd();
    if (markdown) {
      if (content) content += "\n\n";
      const start = content.length;
      content += markdown;
      blocks.push({
        kind: "prose",
        start,
        end: content.length,
        citations: citations.map(({ evidence_id, offset }) => ({
          evidence_id,
          offset: Math.min(Math.max(offset - lead, 0), markdown.length),
        })),
      });
    }
    lines = [];
    length = 0;
    citations = [];
  };
  /** Cites at the end of the prose so far; before any prose there is no sentence to attach to. */
  const citeAtEnd = (evidence_id: string) => {
    if (lines.some((line) => line.trim()))
      citations.push({ evidence_id, offset: lines.join("\n").trimEnd().length });
    else {
      const last = blocks.findLast((b) => b.kind === "prose");
      last?.citations.push({ evidence_id, offset: last.end - last.start });
    }
  };

  for (const line of text.split("\n")) {
    if (MARKER_LINE.test(line)) {
      for (const [, id] of line.matchAll(MARKER)) {
        if (!id || !known(id)) continue;
        if (exhibited.has(id)) citeAtEnd(id);
        else {
          close();
          blocks.push({ kind: "exhibit", evidence_id: id });
          exhibited.add(id);
        }
      }
      continue;
    }
    let written = "";
    let from = 0;
    for (const match of line.matchAll(MARKER)) {
      written += line.slice(from, match.index).trimEnd();
      from = match.index + match[0].length;
      if (known(match[1]!))
        citations.push({ evidence_id: match[1]!, offset: length + written.length });
    }
    written += line.slice(from);
    lines.push(written);
    length += written.length + 1;
  }
  close();
  const cites = exhibited.size > 0 || blocks.some((b) => b.kind === "prose" && b.citations.length);
  if (!cites && fallback) blocks.push({ kind: "exhibit", evidence_id: fallback });
  return { content, blocks };
}

/** The evidence a brief exhibits, and with what its prose cites. */
export function evidenceIn(blocks: readonly StoredBlock[]) {
  const exhibited = new Set(blocks.flatMap((b) => (b.kind === "exhibit" ? [b.evidence_id] : [])));
  const cited = blocks.flatMap((b) =>
    b.kind === "prose" ? b.citations.map((c) => c.evidence_id) : [],
  );
  return { exhibited, named: new Set([...exhibited, ...cited]) };
}

/** The blocks of a brief as they are shown. */
export function shownBlocks({ content, blocks }: Brief): BriefBlock[] {
  return blocks.map((block) =>
    block.kind === "prose"
      ? {
          kind: "prose",
          markdown: content.slice(block.start, block.end),
          citations: block.citations,
          numbers: [],
        }
      : block,
  );
}

/** A brief as its author wrote it, markers included, for the model to read back. */
export function citedText({ content, blocks }: Brief): string {
  return blocks
    .flatMap((block) => {
      if (block.kind === "exhibit") return [`[${block.evidence_id}]`];
      if (block.kind === "clarification")
        return [
          `（已向用户追问：${block.question} 选项：${block.options.map((o) => o.label).join(" / ")}）`,
        ];
      if (block.kind === "proposal") return [];
      let text = content.slice(block.start, block.end);
      for (const { evidence_id, offset } of block.citations.toReversed())
        text = `${text.slice(0, offset)}[${evidence_id}]${text.slice(offset)}`;
      return [text];
    })
    .join("\n\n");
}
