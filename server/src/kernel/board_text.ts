import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { TextRevision } from "../protocol/agent.ts";
import { type MarkdownTile, MAX_BOARD_TEXT, isModelText } from "../protocol/boards.ts";
import { kernelErrors } from "./errors.ts";

const reader = unified().use(remarkParse).use(remarkGfm).freeze();

/** Offsets refer to the original UTF-16 source, including CRLF. Never serialize untouched prose. */
function blocks(text: string) {
  return reader.parse(text).children.map(({ type, position }) => {
    const start = position?.start.offset;
    const end = position?.end.offset;
    if (
      start === undefined ||
      end === undefined ||
      type === "definition" ||
      type === "footnoteDefinition"
    )
      throw kernelErrors.validation("正文含跨段定义或无法定位的内容，请在原页编辑");
    return { type, start, end, raw: text.slice(start, end) };
  });
}

/** Give the model direct 1-based paragraph addresses alongside start lines, without copying prose. */
export function boardParagraphs(text: string): { paragraph: number; line: number }[] {
  const result: { paragraph: number; line: number }[] = [];
  for (const block of reader.parse(text).children) {
    if (block.type === "paragraph") {
      result.push({ paragraph: result.length + 1, line: block.position!.start.line });
    }
  }
  return result;
}

export type ParagraphEditInput = Omit<TextRevision, "paragraph"> & { paragraph?: number };

const PARAGRAPH_MISMATCH = () =>
  kernelErrors.conflict(
    "段落与原文不一致，请重新读取正文后再修改",
    "请重新调用 catalog({ inspect: { boards: [board_id] } }) 读取最新正文与 paragraphs 后再提交修订。",
  );

/** Resolves optional paragraph indices and applies edits in a single Markdown parse pass. */
export function reviseParagraphs(
  tile: MarkdownTile,
  rawEdits: readonly ParagraphEditInput[],
  document: boolean,
): { edits: TextRevision[]; pieces: MarkdownTile[]; paragraphCount: number } {
  const text = tile.markdown_text;
  const source = blocks(text);
  const paragraphs = source.filter((b) => b.type === "paragraph");
  const resolved: TextRevision[] = [];
  const pending = new Map<number, string>();
  for (const edit of rawEdits) {
    let paragraph = edit.paragraph;
    if (paragraph === undefined) {
      const matches = paragraphs.flatMap((p, index) => (p.raw === edit.before ? [index + 1] : []));
      if (matches.length > 1) {
        throw kernelErrors.validation(
          `正文中存在多段完全相同的文字，请传入 paragraph 指定要修改第几段（可选：${matches.join("、")}）`,
        );
      }
      if (matches.length === 0) throw PARAGRAPH_MISMATCH();
      paragraph = matches[0]!;
    }
    const target = paragraphs[paragraph - 1];
    if (!target || target.raw !== edit.before) throw PARAGRAPH_MISMATCH();
    if (pending.has(target.start)) throw kernelErrors.validation("一次修改不能重复指定同一段");
    if (edit.before === edit.after) throw kernelErrors.validation("修改前后内容相同");
    pending.set(target.start, edit.after);
    resolved.push({ ...edit, paragraph });
  }
  resolved.sort((a, b) => a.paragraph - b.paragraph);

  const pieces: MarkdownTile[] = [];
  // A grid cell keeps its geometry. In documents only changes of origin need a boundary.
  const expected = source.map(({ type, raw, start, end }, index) => {
    const after = pending.get(start);
    const model = !document || isModelText(tile) || after !== undefined;
    const prior = pieces.at(-1);
    const previousEnd = source[index - 1]?.end ?? 0;
    const content = after ?? raw;
    if (prior && isModelText(prior) === model) {
      prior.markdown_text += text.slice(previousEnd, start) + content;
    } else {
      // The tile boundary replaces the blank line. Preserve indentation on the new first line.
      const prefix = text.slice(previousEnd, start);
      const indent = index
        ? prefix.slice(Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf("\r")) + 1)
        : prefix;
      pieces.push({
        markdown_text: indent + content,
        ...(model && { model_authored: true }),
        ...(tile.authored_publication_version && {
          authored_publication_version: tile.authored_publication_version,
        }),
      });
    }
    if (index === source.length - 1) pieces.at(-1)!.markdown_text += text.slice(end);
    return { type, raw: content };
  });

  if (pieces.some((p) => p.markdown_text.length > MAX_BOARD_TEXT))
    throw kernelErrors.validation("修改后正文超出长度限制，请缩短后再试");
  const actual = pieces.flatMap((p) => blocks(p.markdown_text));
  if (
    actual.length !== expected.length ||
    actual.some((b, i) => b.type !== expected[i]!.type || b.raw !== expected[i]!.raw)
  )
    throw kernelErrors.validation("修改会改变段落结构，请仅改写指定的普通段落");
  return { edits: resolved, pieces, paragraphCount: paragraphs.length };
}

// Tiptap can normalize Markdown delimiters and line endings on an otherwise unedited node.
const structure = (node: unknown) =>
  JSON.stringify(node, (key, value) => (key === "position" ? undefined : value));

export function sharesBlock(previous: string, next: string): boolean {
  const old = new Set(reader.parse(previous).children.map(structure));
  return reader.parse(next).children.some((node) => old.has(structure(node)));
}

/** A chart can divide a paragraph, even inside an inline mark. Compare the ordered
 * text and formatting on both sides without relying on a client-supplied author. */
export function sameProse(whole: string, fragments: string[]): boolean {
  const signature = (texts: string[]) => {
    const parts: { style: string; text: string }[] = [];
    type Inline = Extract<
      ReturnType<typeof reader.parse>["children"][number],
      { type: "paragraph" }
    >["children"][number];
    function collect(node: Inline, path: string[]) {
      if ("children" in node) {
        const { children, ...mark } = node;
        for (const child of children) collect(child, [...path, structure(mark)]);
      } else if (node.type === "text") {
        const style = JSON.stringify(path);
        const last = parts.at(-1);
        if (last?.style === style) last.text += node.value;
        else parts.push({ style, text: node.value });
      } else parts.push({ style: structure([path, node]), text: "" });
    }
    for (const text of texts) {
      for (const node of reader.parse(text).children) {
        if (node.type === "paragraph") {
          for (const child of node.children) collect(child, []);
        } else parts.push({ style: structure(node), text: "" });
      }
    }
    return JSON.stringify(parts);
  };
  return signature([whole]) === signature(fragments);
}
