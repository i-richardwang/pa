import {
  type BoardTileView,
  type BoardView,
  isModelText,
  MAX_BOARD_TEXT,
  MAX_BOARD_TILES,
  nextDocumentLayout,
  TILE_ROWS,
} from "@pa/server/console-protocol";
import type { Editor, JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { toTileInputs, type TileInput } from "./board_model";
import { parseProse, serializeProse } from "./prose";

export type DocumentSnapshot = { keys: string[]; tiles: TileInput[]; index?: number };
type Source = { raw: string; nodes: Node[]; originalKey?: string; splitFrom?: string };

function splitKey(viewKey: string) {
  return `split:${viewKey}`;
}

function sourceOf(editor: Editor, raw: string, originalKey: string): Source {
  const nodes = parseProse(editor, raw).map((node) =>
    editor.schema.nodeFromJSON({
      ...node,
      attrs: { ...node.attrs, origin: originalKey },
    }),
  );
  if (!nodes.length) throw new Error("暂时无法编辑这段文字");
  return { raw, nodes, originalKey };
}

function modelRange(group: Node[], source?: Source) {
  const text = (nodes: Node[]) => nodes.map((n) => n.textContent).join("");
  if (!source || text(group) === text(source.nodes)) return [0, group.length] as const;
  const originals = new Set(source.nodes.map((n) => JSON.stringify(n)));
  const kept = (n: Node) => originals.has(JSON.stringify(n));
  return [group.findIndex(kept), group.findLastIndex(kept) + 1] as const;
}

function sameTile(a: TileInput, b: TileInput) {
  const { x, y, w, h, span } = a.layout;
  if (
    a.id !== b.id ||
    x !== b.layout.x ||
    y !== b.layout.y ||
    w !== b.layout.w ||
    h !== b.layout.h ||
    span !== b.layout.span
  )
    return false;
  switch (a.kind) {
    case "markdown":
      return b.kind === "markdown" && a.markdown_text === b.markdown_text;
    case "artifact":
      return b.kind === "artifact" && a.artifact_id === b.artifact_id;
    case "retain":
      return b.kind === "retain";
  }
}

/** Never split inside a paragraph, table or list. Its Markdown may not be valid in isolation. */
function* encode(editor: Editor, nodes: Node[]): Generator<Source> {
  if (!nodes.length) return;
  const raw = serializeProse(
    editor,
    nodes.map((n) => n.toJSON()),
  );
  if (raw.length <= MAX_BOARD_TEXT) {
    if (raw.trim()) yield { raw, nodes };
    return;
  }
  if (nodes.length === 1) throw new Error("单个段落、表格或列表超过 30,000 字，请拆分后再保存");
  const cut = Math.floor(nodes.length / 2);
  yield* encode(editor, nodes.slice(0, cut));
  yield* encode(editor, nodes.slice(cut));
}

function replaceDiff(tr: Transaction, before: Node, after: Node, offset: number) {
  const from = before.content.findDiffStart(after.content);
  if (from === null) return;
  const { a, b } = before.content.findDiffEnd(after.content)!;
  // Repeated text can put the common suffix inside the common prefix.
  const overlap = Math.max(0, from - Math.min(a, b));
  tr.replace(offset + from, offset + a + overlap, after.slice(from, b + overlap));
}

// A trailing caret paragraph can appear or disappear when the last figure moves.
function blockCount(doc: Node) {
  const last = doc.lastChild;
  return (
    doc.childCount -
    Number(last?.type.name === "paragraph" && !last.attrs.origin && !last.content.size)
  );
}

function moveSelection(tr: Transaction, selection: TextSelection) {
  const { $anchor, $head } = selection;
  if (!$anchor.depth || !$anchor.sameParent($head)) return;
  const index = $anchor.index(0);
  const block = $anchor.doc.child(index);
  const exact = tr.doc.children.some((n) => n.eq(block));
  const matches = (n: Node) =>
    exact ? n.eq(block) : n.type === block.type && n.content.eq(block.content);
  const ordinal = $anchor.doc.children.slice(0, index).filter(matches).length;
  let match = 0;
  tr.doc.forEach((node, pos) => {
    if (!matches(node) || match++ !== ordinal) return;
    const delta = pos - $anchor.before(1);
    tr.setSelection(TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta));
  });
}

/** A page session owns the mapping from local node identities to the last acknowledged rows.
 * The editor history never receives query results, server IDs assigned on save or access grants. */
export class DocumentSession {
  base: BoardView;
  private rows = new Map<string, BoardTileView>();
  private originals = new Map<string, Source>();
  private references = new Map<string, string>();
  private loaded?: { doc: Node; revision: number };

  constructor(board: BoardView) {
    this.base = board;
    this.acknowledge(
      board,
      board.tiles.map((t) => t.id),
    );
  }

  acknowledge(board: BoardView, keys: string[], doc?: Node) {
    if (
      board.id !== this.base.id ||
      keys.length !== board.tiles.length ||
      new Set(keys).size !== keys.length
    )
      throw new Error("保存返回的内容与草稿不一致，请核对最新版本");
    if (doc) this.loaded = { doc, revision: board.revision };
    this.base = board;
    this.rows.clear();
    board.tiles.forEach((tile, i) => {
      const key = keys[i]!;
      this.rows.set(key, tile);
      if (tile.kind === "artifact") {
        if (tile.available) this.references.set(key, tile.artifact_id);
        else this.references.delete(key);
      }
    });
  }

  // Access can change independently of the document revision. Do not import a competing edit.
  refreshAccess(board: BoardView) {
    if (board === this.base || board.id !== this.base.id || board.revision !== this.base.revision)
      return;
    if (
      board.tiles.length !== this.base.tiles.length ||
      board.tiles.some((t, i) => t.id !== this.base.tiles[i]?.id)
    )
      return;
    this.acknowledge(board, [...this.rows.keys()]);
  }

  tile(key: string, current: BoardView) {
    const row = this.rows.get(key);
    if (!row || current === this.base || current.revision < this.base.revision) return row;
    const latest = current.tiles.find((tile) => tile.id === row.id);
    // Hide revoked previews immediately, even when a newer revision conflicts with the draft.
    return latest?.kind === "artifact" &&
      (!latest.available || current.revision === this.base.revision)
      ? latest
      : row;
  }

  /** A retained reference can move, but never disappear via delete, cut, paste or undo. */
  issue(doc: Node): string | null {
    const seen = new Set<string>();
    for (const node of doc.children) {
      if (node.type.name !== "viewBlock") continue;
      const key = node.attrs.localKey;
      if (!key) return "视图引用已失效，请重新选择";
      if (seen.has(key)) return "移动视图时请松开复制键";
      seen.add(key);
    }
    for (const [key, tile] of this.rows) {
      if (tile.kind === "artifact" && !tile.available && !seen.has(key))
        return "不可用的视图需在阅读页明确移出";
    }
    return null;
  }

  unchanged(snapshot: DocumentSnapshot) {
    return (
      snapshot.index === undefined &&
      snapshot.tiles.length === this.base.tiles.length &&
      toTileInputs(this.base.tiles).every((tile, i) => sameTile(tile, snapshot.tiles[i]!))
    );
  }

  private parse(editor: Editor, board: BoardView) {
    const content: Node[] = [];
    const originals = new Map<string, Source>();
    const local = new Map([...this.rows].map(([key, row]) => [row.id, key]));
    const keys = board.tiles.map((tile) => local.get(tile.id) ?? tile.id);
    for (const [index, tile] of board.tiles.entries()) {
      const key = keys[index]!;
      if (tile.kind === "artifact") {
        content.push(
          editor.schema.nodes.viewBlock!.create({ localKey: key, span: tile.layout.span }),
        );
        continue;
      }
      const source = sourceOf(editor, tile.markdown_text, key);
      originals.set(key, source);
      content.push(...source.nodes);
    }
    if (content.at(-1)?.type.name !== "paragraph")
      content.push(editor.schema.nodes.paragraph!.create());
    const doc = editor.schema.topNodeType.createChecked(null, content);
    return { doc, keys, originals, revision: board.revision };
  }

  load(editor: Editor): JSONContent {
    const next = this.parse(editor, this.base);
    this.originals = next.originals;
    this.loaded = next;
    return next.doc.toJSON();
  }

  /** Keep both identities in the insertion transaction so undo rejoins the original source. */
  stageSplit(editor: Editor, tr: Transaction, key: string, end: number) {
    const { children } = tr.doc;
    const right = tr.doc.resolve(end).index();
    const origin = children[right - 2]?.attrs.origin;
    const row = this.rows.get(origin);
    if (row?.kind !== "markdown" || !isModelText(row) || children[right]?.attrs.origin !== origin)
      return;
    const { nodes } = sourceOf(editor, row.markdown_text, origin);
    // Enter at either edge can leave the original identity on a new, manual paragraph.
    const before = tr.before.children;
    const first = before.findIndex((_, start) =>
      nodes.every((node, i) => before[start + i]?.eq(node)),
    );
    const limit = first + nodes.length + children.length - before.length;
    if (first >= 0 && (right - 2 < first || right >= limit)) return;
    tr.doc.forEach((node, pos, index) => {
      if (node.attrs.origin !== origin) return;
      if (first >= 0 && (index < first || index >= limit)) tr.setNodeAttribute(pos, "origin", null);
      else if (index >= right) tr.setNodeAttribute(pos, "origin", splitKey(key));
    });
  }

  /** A saved revision can arrive from the assistant beside this editor. Keep the editor
   * and its local keys alive so selection and history can map through the changed range. */
  receiveRevision(editor: Editor, board: BoardView): boolean {
    const base = this.base;
    if (
      board.id !== base.id ||
      board.archived ||
      board.revision <= base.revision ||
      board.title !== base.title ||
      board.description !== base.description ||
      board.layout_mode !== base.layout_mode ||
      board.preset !== base.preset ||
      board.visibility !== base.visibility ||
      board.owner !== base.owner
    )
      return false;
    const previous = new Map(base.tiles.map((tile) => [tile.id, tile.kind]));
    const kept = board.tiles.filter((tile) => previous.get(tile.id) === tile.kind);
    if (kept.length !== base.tiles.length) return false;
    const moved = kept.some((tile, i) => tile.id !== base.tiles[i]!.id);
    // A new text origin may split a passage without adding a block to the document.
    const split = kept.length < board.tiles.length;
    if (split && board.tiles.some((t) => t.kind === "artifact" && !previous.has(t.id)))
      return false;
    const next = this.parse(editor, board);
    const { doc, tr, selection } = editor.state;
    if (split && blockCount(doc) !== blockCount(next.doc)) return false;
    if (moved) {
      replaceDiff(tr, doc, next.doc, 0);
      if (selection instanceof TextSelection) moveSelection(tr, selection);
    }
    // Apply each revision independently so history and selection between two edits survive.
    else if (doc.childCount === next.doc.childCount) {
      doc.forEach((node, pos, index) => {
        const target = next.doc.child(index);
        if (node.eq(target)) return;
        const at = tr.mapping.map(pos);
        if (node.type === target.type && node.attrs.origin !== target.attrs.origin)
          tr.setNodeAttribute(at, "origin", target.attrs.origin);
        if (tr.doc.child(index).sameMarkup(target)) replaceDiff(tr, node, target, at + 1);
        else tr.replaceWith(at, at + node.nodeSize, target);
      });
    } else replaceDiff(tr, doc, next.doc, 0);
    if (tr.docChanged) {
      if (!tr.doc.eq(next.doc)) return false;
      editor.view.dispatch(
        closeHistory(tr).setMeta("addToHistory", false).setMeta("preventUpdate", true),
      );
      if (!editor.state.doc.eq(next.doc)) return false;
    }
    this.acknowledge(board, next.keys);
    this.originals = next.originals;
    this.loaded = next;
    return true;
  }

  /** Keep intact Markdown byte-for-byte. A partial edit can still carry the source
   * identity when another block is untouched. The server verifies the submitted text. */
  private *passages(editor: Editor, doc: Node): Generator<Source | Node> {
    const children = doc.children;
    const splitting = new Map<string, string>();
    for (let i = 1; i < children.length - 1; i++) {
      const key = children[i]!.attrs.localKey;
      if (!key || this.rows.has(key) || children[i + 1]!.attrs.origin !== splitKey(key)) continue;
      const parent = children[i - 1]!.attrs.origin;
      const row = this.rows.get(parent);
      if (row?.kind === "markdown" && isModelText(row)) splitting.set(splitKey(key), parent);
    }
    const parents = new Set(splitting.values());
    let prose: Node[] = [];
    for (let i = 0; i < children.length; i++) {
      const node = children[i]!;
      const key = node.attrs.origin;
      const row = this.rows.get(key);
      const matches = (candidate: Source) =>
        i + candidate.nodes.length <= children.length &&
        candidate.nodes.every((n, j) => n.eq(children[i + j]!));
      let source = this.originals.get(key);
      const model = row?.kind === "markdown" && isModelText(row);
      if (model && (!source || (source.raw !== row.markdown_text && !matches(source)))) {
        source = sourceOf(editor, row.markdown_text, key);
        if (!this.originals.has(key)) this.originals.set(key, source);
      }
      const intact = source && matches(source) ? source : undefined;
      const split = splitting.has(key) || parents.has(key);
      if (split || (!intact && model && source)) {
        let end = i + 1;
        while (end < children.length && children[end]!.attrs.origin === key) end++;
        const group = children.slice(i, end);
        const [start, limit] = modelRange(group, split ? undefined : source);
        if (start === -1) prose.push(...group);
        else {
          prose.push(...group.slice(0, start));
          yield* encode(editor, prose);
          const part = group.slice(start, limit);
          if (
            !split &&
            source &&
            part.length === source.nodes.length &&
            part.every((n, j) => n.eq(source.nodes[j]!))
          )
            yield source;
          else
            for (const section of encode(editor, part))
              yield { ...section, originalKey: key, splitFrom: splitting.get(key) };
          prose = group.slice(limit);
        }
        i = end - 1;
        continue;
      }
      if (!intact && node.type.name !== "viewBlock") {
        prose.push(node);
        continue;
      }
      yield* encode(editor, prose);
      prose = [];
      if (intact) {
        yield intact;
        i += intact.nodes.length - 1;
      } else yield node;
    }
    yield* encode(editor, prose);
  }

  snapshot(editor: Editor, doc: Node, pending?: string): DocumentSnapshot {
    const issue = this.issue(doc);
    if (issue) throw new Error(issue);
    if (!pending && this.loaded?.revision === this.base.revision && this.loaded.doc.eq(doc))
      return { keys: [...this.rows.keys()], tiles: toTileInputs(this.base.tiles) };

    const out: DocumentSnapshot = { keys: [], tiles: [] };
    const layout = (h: number) => nextDocumentLayout([...this.base.tiles, ...out.tiles], h);
    const writeText = (key: string, markdown_text: string, split_from?: string) => {
      const row = this.rows.get(key);
      out.keys.push(key);
      out.tiles.push({
        kind: "markdown",
        id: row?.id,
        ...(split_from && { split_from }),
        markdown_text,
        layout: row?.layout ?? layout(TILE_ROWS.compact),
      });
    };

    // A fresh paragraph has no origin until reopened. Retain the acknowledged row of
    // the same text or slot even when its left neighbour changed during a drag.
    const manual = new Map<string, string>();
    const following = new Map<string | undefined, string>();
    let previous: string | undefined;
    for (const [key, row] of this.rows) {
      if (row.kind === "markdown" && !isModelText(row)) {
        manual.set(key, row.markdown_text);
        following.set(previous, key);
      }
      previous = key;
    }
    const reusable = (key: string | undefined): key is string =>
      key !== undefined && manual.has(key) && !out.keys.includes(key);
    let text = "";
    let preferred: string | undefined;
    let serial = 0;
    const flush = () => {
      if (!text) return;
      const slot = following.get(out.keys.at(-1));
      let key = preferred ?? [...manual.keys()].find((k) => reusable(k) && manual.get(k) === text);
      if (!key && reusable(slot)) key = slot;
      if (!key) {
        do {
          key = `prose:${serial++}`;
        } while (this.rows.has(key) || out.keys.includes(key));
      }
      writeText(key, text);
      preferred = undefined;
      text = "";
    };

    for (const piece of this.passages(editor, doc)) {
      if ("raw" in piece) {
        const { originalKey, raw, nodes } = piece;
        const row = originalKey ? this.rows.get(originalKey) : undefined;
        if (originalKey && piece.splitFrom) {
          flush();
          writeText(originalKey, raw, this.rows.get(piece.splitFrom)!.id);
          continue;
        }
        if (
          originalKey &&
          row?.kind === "markdown" &&
          isModelText(row) &&
          !out.keys.includes(originalKey)
        ) {
          flush();
          writeText(originalKey, raw);
          continue;
        }
        if (text && text.length + 2 + raw.length > MAX_BOARD_TEXT) flush();
        text = text ? `${text}\n\n${raw}` : raw;
        preferred ??= nodes.find((n) => n.attrs.origin && reusable(n.attrs.origin))?.attrs.origin;
        continue;
      }
      flush();
      const node = piece;
      const key = node.attrs.localKey;
      out.keys.push(key);
      if (key === pending) {
        out.index = out.tiles.length;
        continue;
      }
      const row = this.rows.get(key);
      const box = {
        ...(row?.layout ?? layout(TILE_ROWS.standard)),
        span: node.attrs.span ?? undefined,
      };
      if (row?.kind === "artifact" && !row.available) {
        out.tiles.push({ id: row.id, kind: "retain", layout: box });
      } else {
        const ref = this.references.get(key);
        if (!ref) throw new Error("视图引用已失效，请重新选择");
        out.tiles.push({ id: row?.id, kind: "artifact", artifact_id: ref, layout: box });
      }
    }
    flush();
    if (pending && out.index === undefined) throw new Error("请在正文段落中插入视图");
    if (out.keys.length > MAX_BOARD_TILES)
      throw new Error(`页面最多容纳 ${MAX_BOARD_TILES} 个文字区段与视图，请精简后保存`);
    return out;
  }
}
