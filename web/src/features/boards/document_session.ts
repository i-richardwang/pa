import {
  type BoardTileView,
  type BoardView,
  MAX_BOARD_TEXT,
  MAX_BOARD_TILES,
  nextDocumentLayout,
  TILE_ROWS,
} from "@pa/server/console-protocol";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { toTileInputs, type TileInput } from "./board_model";
import { parseProse, serializeProse } from "./prose";

export type DocumentSnapshot = { keys: string[]; tiles: TileInput[]; index?: number };
type Source = { raw: string; nodes: Node[]; originalKey?: string };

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

  acknowledge(board: BoardView, keys: string[]) {
    if (
      board.id !== this.base.id ||
      keys.length !== board.tiles.length ||
      new Set(keys).size !== keys.length
    )
      throw new Error("保存返回的内容与草稿不一致，请核对最新版本");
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

  load(editor: Editor): JSONContent {
    const content: Node[] = [];
    this.originals.clear();
    for (const [key, tile] of this.rows) {
      if (tile.kind === "artifact") {
        content.push(
          editor.schema.nodes.viewBlock!.create({ localKey: key, span: tile.layout.span }),
        );
        continue;
      }
      const nodes = parseProse(editor, tile.markdown_text).map((node) =>
        editor.schema.nodeFromJSON({
          ...node,
          attrs: { ...node.attrs, origin: key },
        }),
      );
      if (!nodes.length) throw new Error("暂时无法编辑这段文字");
      this.originals.set(key, {
        originalKey: key,
        raw: tile.markdown_text,
        nodes,
      });
      content.push(...nodes);
    }
    if (content.at(-1)?.type.name !== "paragraph")
      content.push(editor.schema.nodes.paragraph!.create());
    const doc = editor.schema.topNodeType.createChecked(null, content);
    this.loaded = { doc, revision: this.base.revision };
    return doc.toJSON();
  }

  /** Origin is a hint for preserving Markdown, never a paragraph boundary. A split can
   * copy it onto new nodes, so require an exact match of the complete source passage. */
  private *passages(editor: Editor, doc: Node): Generator<Source | Node> {
    const children = doc.children;
    let prose: Node[] = [];
    for (let i = 0; i < children.length; i++) {
      const node = children[i]!;
      const source = this.originals.get(node.attrs.origin);
      const intact =
        source &&
        i + source.nodes.length <= children.length &&
        source.nodes.every((n, j) => n.eq(children[i + j]!));
      if (!intact && node.type.name !== "viewBlock") {
        prose.push(node);
        continue;
      }
      yield* encode(editor, prose);
      prose = [];
      if (intact) {
        yield source;
        i += source.nodes.length - 1;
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
    const writeText = (key: string, markdown_text: string) => {
      const row = this.rows.get(key);
      out.keys.push(key);
      out.tiles.push({
        kind: "markdown",
        id: row?.id,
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
      if (row.kind === "markdown" && !row.authored_publication_version) {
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
        if (
          originalKey &&
          row?.kind === "markdown" &&
          row.authored_publication_version &&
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
