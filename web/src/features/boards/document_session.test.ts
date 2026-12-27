import { expect, test } from "bun:test";
import type { BoardTileView, BoardView } from "@pa/server/console-protocol";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { DocumentSession } from "./document_session";
import { documentNodes, stageView } from "./DocumentView";
import { proseExtensions } from "./prose";

const layout = { x: 6, y: 0, w: 6, h: 4 };
const raw =
  "## 小结\n\n* 2026-11 [说明](https://example.com)\n* 第二项\n\n| 组织 | 人数 |\n| --- | ---: |\n| 甲 | 3 |\n";
const narrative: BoardTileView = {
  id: "model",
  position: 0,
  kind: "markdown",
  markdown_text: raw,
  authored_publication_version: "v1",
  layout,
};
const body: BoardTileView = {
  kind: "markdown",
  id: "human",
  position: 2,
  markdown_text: "前后",
  layout: { ...layout, y: 9 },
};
const hidden: BoardTileView = {
  kind: "artifact",
  id: "hidden",
  position: 1,
  available: false,
  message: "不可用",
  layout,
};
const visible = {
  kind: "artifact",
  id: "view1",
  position: 1,
  available: true,
  artifact_id: "saved",
  layout,
} as BoardTileView;

function documentWith(tiles: BoardTileView[]) {
  const board = { id: "b", revision: 1, tiles } as BoardView;
  const session = new DocumentSession(board);
  const editor = new Editor({
    element: null,
    extensions: [...proseExtensions(true), ...documentNodes(session, () => {})],
    onBeforeCreate: ({ editor }) => {
      editor.options.content = session.load(editor);
    },
  });
  return { editor, session, board };
}

test("一次文字修改不改变相邻两张图的坐标，AI 表格、列表和外链保持原串", () => {
  const { editor, session } = documentWith([
    narrative,
    hidden,
    { ...visible, layout: { ...layout, x: 0 } },
    body,
  ]);
  const doc = editor.state.doc;
  const next = editor.state.tr.insertText("中", doc.content.size - 2).doc;
  const { tiles } = session.snapshot(editor, next);
  expect(tiles).toEqual([
    { id: "model", kind: "markdown", layout, markdown_text: raw },
    { kind: "retain", id: "hidden", layout },
    { kind: "artifact", id: "view1", artifact_id: "saved", layout: { ...layout, x: 0 } },
    { kind: "markdown", id: "human", markdown_text: "前中后", layout: body.layout },
  ]);
  expect(!session.issue(next)).toBe(true);
  expect(!session.issue(editor.schema.topNodeType.create(null, doc.lastChild))).toBe(false);
  editor.destroy();
});

test("在段中插图，拆分前后文字并给新行分配独立身份；取消时原稿不变", () => {
  const { editor, session } = documentWith([body]);
  const original = editor.state.doc;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(original, 2)));
  const staged = stageView(editor, "local");
  const shot = session.snapshot(editor, staged.doc, "local");
  expect(shot.index).toBe(1);
  expect(shot.tiles).toMatchObject([{ id: "human", markdown_text: "前" }, { markdown_text: "后" }]);
  expect(shot.tiles[1]!.id).toBeUndefined();
  expect(editor.state.doc.eq(original)).toBe(true);
  expect(staged.selection.$from.parent.textContent).toBe("后");
  editor.destroy();
});

test("删除落库后撤销，视图保留原引用，服务端重新分配块的身份", () => {
  const { editor, session, board } = documentWith([visible, body]);
  const restored = editor.state.doc;
  session.acknowledge({ ...board, revision: 2, tiles: [body] }, [body.id]);
  const revived = session.snapshot(editor, restored);
  expect(revived.tiles[0]).toMatchObject({ kind: "artifact", artifact_id: "saved" });
  expect(revived.tiles[0]!.id).toBeUndefined();
  session.acknowledge(
    { ...board, revision: 3, tiles: [{ ...visible, id: "new" }, body] },
    revived.keys,
  );
  expect(session.snapshot(editor, restored).tiles[0]!.id).toBe("new");
  editor.destroy();
});

test("权限变更不必改动版本，原地锁定失效引用，恢复后沿用原来的编辑历史", () => {
  const { editor, session, board } = documentWith([visible, body]);
  const doc = editor.state.doc;
  const removed = doc.cut(1);
  const revoked = { ...board, tiles: [{ ...hidden, id: visible.id }, body] };
  expect(session.tile(visible.id, revoked)).toMatchObject({ available: false });
  session.refreshAccess(revoked);
  expect(!session.issue(removed)).toBe(false);
  expect(session.snapshot(editor, doc).tiles[0]).toMatchObject({ kind: "retain", id: visible.id });
  session.refreshAccess({ ...board, revision: 2 });
  expect(!session.issue(removed)).toBe(false);
  session.refreshAccess(board);
  expect(!session.issue(removed)).toBe(true);
  expect(session.snapshot(editor, doc).tiles[0]).toMatchObject({ artifact_id: "saved" });
  editor.destroy();
});

test("长报告的自然段不各自占用瓦片额度", () => {
  const { editor, session } = documentWith([]);
  const doc = editor.schema.topNodeType.create(
    null,
    Array.from({ length: 120 }, (_, i) =>
      editor.schema.nodes.paragraph!.create(null, editor.schema.text(`段落${i}`)),
    ),
  );
  expect(session.snapshot(editor, doc).tiles).toHaveLength(1);
  editor.destroy();
});

function commit(session: DocumentSession, snapshot: ReturnType<DocumentSession["snapshot"]>) {
  const { base } = session;
  const tiles = snapshot.tiles.map((t, position): BoardTileView => {
    const id = t.id ?? `row-${base.revision}-${position}`;
    if (t.kind === "artifact")
      return { ...visible, ...t, available: true, id, position } as BoardTileView;
    if (t.kind === "retain") return { ...hidden, id, position, layout: t.layout };
    const old = base.tiles.find((prev) => prev.id === id);
    const version =
      old?.kind === "markdown" && old.markdown_text === t.markdown_text
        ? old.authored_publication_version
        : undefined;
    return { ...t, id, position, authored_publication_version: version };
  });
  session.acknowledge({ ...base, revision: base.revision + 1, tiles }, snapshot.keys);
}

test("反复回车、自动保存并重新打开，人工段落仍只使用一行存储", () => {
  let tiles: BoardTileView[] = [body];
  for (let open = 0; open < 4; open++) {
    const { editor, session } = documentWith(tiles);
    expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
    for (let i = 0; i < 30; i++) {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.commands.splitBlock();
      editor.commands.insertContent({ type: "text", text: `第${open * 30 + i + 1}段` });
      const shot = session.snapshot(editor, editor.state.doc);
      expect(session.unchanged(shot)).toBe(false);
      expect(shot.keys).toEqual([body.id]);
      commit(session, shot);
      expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
    }
    tiles = session.base.tiles;
    expect(tiles[0]?.id).toBe(body.id);
    editor.destroy();
  }
  const { editor } = documentWith(tiles);
  expect(editor.state.doc.childCount).toBe(121);
  expect(editor.state.doc.lastChild?.textContent).toBe("第120段");
  editor.destroy();
});

test("在原文首尾回车补写时，继承了同一 origin 的新段不能抢走 AI 原文的身份", () => {
  const source = { ...narrative, markdown_text: "*原句*\n\n结论  \n依据" };
  const { editor, session } = documentWith([source]);
  editor.commands.setTextSelection(1);
  editor.commands.splitBlock();
  editor.commands.setTextSelection(1);
  editor.commands.insertContent({ type: "text", text: "前言" });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.splitBlock();
  editor.commands.insertContent({ type: "text", text: "后记" });
  const shot = session.snapshot(editor, editor.state.doc);
  expect(shot.tiles).toMatchObject([
    { markdown_text: "前言" },
    { id: source.id, markdown_text: source.markdown_text, layout: source.layout },
    { markdown_text: "后记" },
  ]);
  expect(shot.tiles[0]!.id).toBeUndefined();
  expect(shot.tiles[2]!.id).toBeUndefined();
  commit(session, shot);
  expect(session.base.tiles[1]).toMatchObject({ authored_publication_version: "v1" });
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  const edited = editor.state.tr.insertText("改", editor.state.doc.firstChild!.nodeSize + 1).doc;
  const rewritten = session.snapshot(editor, edited);
  expect(rewritten.tiles).toHaveLength(1);
  commit(session, rewritten);
  expect(session.base.tiles[0]).not.toHaveProperty("authored_publication_version", "v1");
  editor.destroy();
});

test("未编辑的相邻旧文本按原串保存；移除中间视图再撤销不会复用已删除的远端 ID", () => {
  const right = { ...body, id: "right", markdown_text: "* 后续" };
  const { editor, session } = documentWith([body, visible, right]);
  const original = editor.state.doc;
  const start = original.firstChild!.nodeSize;
  const next = editor.state.tr.delete(start, start + 1).doc;
  const merged = session.snapshot(editor, next);
  expect(merged.tiles).toMatchObject([{ id: body.id, markdown_text: "前后\n\n* 后续" }]);
  commit(session, merged);
  expect(session.unchanged(session.snapshot(editor, next))).toBe(true);
  const undo = session.snapshot(editor, original);
  expect(undo.tiles.map((t) => t.id)).toEqual([body.id, undefined, undefined]);
  expect(undo.keys).toHaveLength(3);
  commit(session, undo);
  expect(session.unchanged(session.snapshot(editor, original))).toBe(true);
  const reloaded = editor.schema.nodeFromJSON(session.load(editor));
  expect(session.unchanged(session.snapshot(editor, reloaded))).toBe(true);
  expect(reloaded.child(1).attrs.localKey).toBe(visible.id);
  const shot = session.snapshot(editor, editor.state.tr.insertText("改", 1).doc);
  expect(shot.tiles.map((t) => t.id)).toEqual(session.base.tiles.map((t) => t.id));
  editor.destroy();
});

test("超过单行存储上限时只沿完整段落拆分，拒绝截断超长的单个节点", () => {
  const { editor, session } = documentWith([]);
  const makeDoc = (texts: string[]) =>
    editor.schema.topNodeType.create(
      null,
      texts.map((text) => editor.schema.nodes.paragraph!.create(null, editor.schema.text(text))),
    );
  const long = "甲".repeat(16000);
  const next = makeDoc([long, long]);
  const shot = session.snapshot(editor, next);
  expect(shot.tiles).toMatchObject([{ markdown_text: long }, { markdown_text: long }]);
  expect(new Set(shot.keys).size).toBe(2);
  commit(session, shot);
  expect(session.unchanged(session.snapshot(editor, next))).toBe(true);
  expect(() => session.snapshot(editor, makeDoc([long + long]))).toThrow(/拆分/);
  editor.destroy();
});

test("未触及的历史正文和令牌不因取消操作重写，变更图幅会被识别", () => {
  const { editor, session } = documentWith([body, { ...body, id: "second" }, visible]);
  const snapshot = session.snapshot(editor, editor.state.doc);
  expect(session.unchanged(snapshot)).toBe(true);
  expect(snapshot.keys).toEqual(["human", "second", "view1"]);
  snapshot.tiles[2]!.layout = { ...layout, span: "half" };
  expect(session.unchanged(snapshot)).toBe(false);
  editor.destroy();
});

test("从空白文档写下的正文在插图前后持续改写，保留对应存储行的身份", () => {
  const { session, editor } = documentWith([]);
  editor.commands.insertContent({ type: "text", text: "新段落" });
  const initial = session.snapshot(editor, editor.state.doc);
  commit(session, initial);
  const first = session.base.tiles[0]!;
  const staged = stageView(editor, "pending", 0);
  const insertion = session.snapshot(editor, staged.doc, "pending");
  expect(insertion.tiles[0]?.id).toBe(first.id);
  expect(insertion.index).toBe(0);
  expect(session.unchanged(insertion)).toBe(false);
  session.acknowledge({ ...session.base, revision: 3, tiles: [visible, first] }, insertion.keys);
  editor.view.dispatch(staged);
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  editor.commands.setTextSelection(2);
  editor.commands.insertContent({ type: "text", text: "继续" });
  const edited = session.snapshot(editor, editor.state.doc);
  expect(edited.tiles[1]).toMatchObject({ id: first.id, markdown_text: "继续新段落" });
  expect(edited.keys).toEqual(insertion.keys);
  editor.destroy();
});
