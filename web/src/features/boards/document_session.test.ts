import { expect, test } from "bun:test";
import type { BoardTileView, BoardView } from "@pa/server/console-protocol";
import { Editor } from "@tiptap/core";
import { history } from "@tiptap/pm/history";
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
  const staged = stageView(editor, session, "local");
  const shot = session.snapshot(editor, staged.doc, "local");
  expect(shot.index).toBe(1);
  expect(shot.tiles).toMatchObject([{ id: "human", markdown_text: "前" }, { markdown_text: "后" }]);
  expect(shot.tiles[1]!.id).toBeUndefined();
  expect(editor.state.doc.eq(original)).toBe(true);
  expect(staged.selection.$from.parent.textContent).toBe("后");
  editor.destroy();
});

test("模型段中插图，后段独立保留来源，重复保存、撤销再重做不复用过期 ID", () => {
  const original = { ...narrative, markdown_text: "**前后**" };
  const { editor, session, board } = documentWith([original, body]);
  editor.registerPlugin(history());
  editor.commands.setTextSelection(2);
  const inserted = stageView(editor, session, "local");
  const shot = session.snapshot(editor, inserted.doc, "local");
  expect(shot.tiles).toMatchObject([
    { id: original.id, markdown_text: "**前**" },
    { split_from: original.id, markdown_text: "**后**" },
    { id: body.id, markdown_text: body.markdown_text },
  ]);
  expect(shot.tiles[1]!.id).toBeUndefined();
  expect(shot.tiles[0]).not.toHaveProperty("split_from");
  const saved = [
    { ...original, markdown_text: "**前**" },
    visible,
    { ...original, id: "tail", markdown_text: "**后**" },
    body,
  ];
  session.acknowledge({ ...board, revision: 2, tiles: saved }, shot.keys);
  editor.view.dispatch(inserted);
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  const later = editor.state.tr.insertText("改", editor.state.doc.content.size - 2).doc;
  expect(session.snapshot(editor, later).tiles).toMatchObject([
    { id: original.id, markdown_text: "**前**" },
    { id: visible.id, artifact_id: "saved" },
    { id: "tail", markdown_text: "**后**" },
    { id: body.id, markdown_text: "前改后" },
  ]);
  expect(editor.commands.undo()).toBe(true);
  const back = session.snapshot(editor, editor.state.doc);
  expect(back.tiles).toMatchObject([
    { id: original.id, markdown_text: original.markdown_text },
    { id: body.id },
  ]);
  session.acknowledge({ ...board, revision: 3 }, back.keys);
  expect(editor.commands.redo()).toBe(true);
  const again = session.snapshot(editor, editor.state.doc);
  expect(again.tiles).toMatchObject([
    { id: original.id, markdown_text: "**前**" },
    { artifact_id: "saved" },
    { split_from: original.id, markdown_text: "**后**" },
    { id: body.id },
  ]);
  expect(again.tiles[2]!.id).toBeUndefined();
  editor.destroy();
});

test("在模型正文里回车不丢失来源，跨段插图也能追溯后半段", () => {
  const original = { ...narrative, markdown_text: "前后" };
  const { editor, session, board } = documentWith([original, body]);
  editor.commands.setTextSelection(2);
  editor.commands.splitBlock();
  const line = session.snapshot(editor, editor.state.doc);
  expect(line.tiles).toMatchObject([
    { id: original.id, markdown_text: "前\n\n后" },
    { id: body.id },
  ]);
  session.acknowledge(
    { ...board, revision: 2, tiles: [{ ...original, markdown_text: "前\n\n后" }, body] },
    line.keys,
  );
  const staged = stageView(editor, session, "local");
  const split = session.snapshot(editor, staged.doc, "local");
  expect(split.tiles).toMatchObject([
    { id: original.id, markdown_text: "前" },
    { split_from: original.id, markdown_text: "后" },
    { id: body.id },
  ]);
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

test("正文修订映射原选区，继续手改时保留没有数据版本的模型原文和不可用引用", () => {
  const { editor, session, board } = documentWith([narrative, hidden, body]);
  const doc = editor.state.doc;
  editor.commands.setTextSelection(doc.content.size - 2);
  const next = {
    ...narrative,
    authored_publication_version: undefined,
    model_authored: true as const,
    markdown_text: "**改写**\n\n第二段。",
  };
  const current = { ...board, revision: 2, tiles: [next, hidden, body] };
  expect(session.receiveRevision(editor, current)).toBe(true);
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 2);
  expect(editor.state.doc.firstChild!.textContent).toBe("改写");
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  const amended = editor.state.tr.insertText("中").doc;
  expect(session.snapshot(editor, amended).tiles).toMatchObject([
    { id: next.id, kind: "markdown", markdown_text: next.markdown_text },
    { id: hidden.id, kind: "retain" },
    { id: body.id, kind: "markdown", markdown_text: "前中后" },
  ]);
  expect(session.receiveRevision(editor, board)).toBe(false);
  expect(session.receiveRevision(editor, { ...current, revision: 3, visibility: "shared" })).toBe(
    false,
  );
  expect(session.receiveRevision(editor, { ...board, revision: 3, tiles: [narrative, body] })).toBe(
    false,
  );
  expect(session.base).toBe(current);
  editor.destroy();
});

test("模型仅修改人工正文中间一段并拆分来源，末段光标和继续编辑的身份不变", () => {
  const { editor, session, board } = documentWith([
    hidden,
    { ...body, markdown_text: "一段。\n\n二段。\n\n末段。" },
  ]);
  editor.commands.setTextSelection(editor.state.doc.content.size - 2);
  const current = {
    ...board,
    revision: 2,
    tiles: [
      hidden,
      { ...body, markdown_text: "一段。" },
      { ...body, id: "model", model_authored: true as const, markdown_text: "**精简**" },
      { ...body, id: "last", markdown_text: "末段。" },
    ],
  };
  expect(session.receiveRevision(editor, current)).toBe(true);
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 2);
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  const changed = session.snapshot(editor, editor.state.tr.insertText("手改").doc);
  expect(changed.tiles).toMatchObject([
    { id: hidden.id, kind: "retain" },
    { id: body.id, markdown_text: "一段。" },
    { id: "model", markdown_text: "**精简**" },
    { id: "last", markdown_text: "末段手改。" },
  ]);
  editor.destroy();
});

test("首尾两段一起修订时不动中间的光标，撤销仅回退本地输入", () => {
  const { editor, session, board } = documentWith([
    { ...body, markdown_text: "甲。\n\n乙。\n\n丙。" },
  ]);
  editor.registerPlugin(history());
  editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 2);
  editor.commands.insertContent({ type: "text", text: "手改" });
  commit(session, session.snapshot(editor, editor.state.doc));
  expect(
    session.receiveRevision(editor, {
      ...board,
      revision: 3,
      tiles: [
        { ...body, model_authored: true, markdown_text: "第一段。" },
        { ...body, id: "middle", markdown_text: "乙手改。" },
        { ...body, id: "last", model_authored: true, markdown_text: "第三段。" },
      ],
    }),
  ).toBe(true);
  expect(editor.state.selection.$from.parent.textContent).toBe("乙手改。");
  expect(editor.state.selection.$from.parentOffset).toBe(3);
  expect(editor.commands.undo()).toBe(true);
  expect(editor.state.doc.textContent).toBe("第一段。乙。第三段。");
  expect(editor.commands.undo()).toBe(false);
  editor.destroy();
});

test("一起改写中段、换图和重排，末段光标随正文移动，文末插入点不计作新增段落", () => {
  const original = { ...body, markdown_text: "开头。\n\n原段。\n\n末段。" };
  const { editor, session, board } = documentWith([visible, original]);
  editor.commands.setTextSelection(editor.state.doc.content.size - 2);
  const replacement = { ...visible, artifact_id: "replacement" } as BoardTileView;
  const revised = [
    { ...body, markdown_text: "开头。" },
    { ...body, id: "model", model_authored: true as const, markdown_text: "新段。" },
    { ...body, id: "tail", markdown_text: "末段。" },
    replacement,
  ];
  expect(session.receiveRevision(editor, { ...board, revision: 2, tiles: revised })).toBe(true);
  expect(editor.state.selection.$from.parent.textContent).toBe("末段。");
  expect(editor.state.selection.$from.parentOffset).toBe(2);
  expect(editor.state.doc.lastChild!.content.size).toBe(0);
  expect(session.snapshot(editor, editor.state.tr.insertText("改").doc).tiles).toMatchObject([
    { id: body.id, markdown_text: "开头。" },
    { id: "model", markdown_text: "新段。" },
    { id: "tail", markdown_text: "末段改。" },
    { id: visible.id, artifact_id: "replacement" },
  ]);
  editor.destroy();
});

test("重复字串中插入或删减时只接纳已提交的修订", () => {
  const { editor, session, board } = documentWith([{ ...body, markdown_text: "甲甲" }]);
  for (const [index, markdown_text] of ["甲甲甲", "甲", "甲乙"].entries()) {
    const current = { ...board, revision: index + 2, tiles: [{ ...body, markdown_text }] };
    expect(session.receiveRevision(editor, current)).toBe(true);
    expect(editor.state.doc.textContent).toBe(markdown_text);
  }
  editor.destroy();
});

test("报告换图调序后本地键跟随对应图块，选区跟随原文，撤销不会带回旧引用", () => {
  const { editor, session, board } = documentWith([visible, body, hidden]);
  editor.registerPlugin(history());
  editor.commands.setTextSelection(3);
  const changed = { ...visible, artifact_id: "replacement" } as BoardTileView;
  const current = { ...board, revision: 2, tiles: [hidden, changed, body] };
  expect(session.receiveRevision(editor, current)).toBe(true);
  expect(editor.state.selection.$from.parent.textContent).toBe(body.markdown_text);
  expect(editor.state.selection.$from.parentOffset).toBe(1);
  expect(editor.state.doc.child(0).attrs.localKey).toBe(hidden.id);
  expect(editor.state.doc.child(1).attrs.localKey).toBe(visible.id);
  expect(session.tile(visible.id, current)).toBe(changed);
  editor.commands.insertContent({ type: "text", text: "改" });
  expect(session.snapshot(editor, editor.state.doc).tiles).toMatchObject([
    { id: hidden.id, kind: "retain" },
    { id: visible.id, artifact_id: "replacement" },
    { id: body.id, markdown_text: "前改后" },
  ]);
  expect(editor.commands.undo()).toBe(true);
  expect(editor.commands.undo()).toBe(false);
  expect(session.unchanged(session.snapshot(editor, editor.state.doc))).toBe(true);
  expect(
    session.receiveRevision(editor, {
      ...current,
      revision: 3,
      tiles: [...current.tiles, { ...visible, id: "extra" }],
    }),
  ).toBe(false);
  expect(
    session.receiveRevision(editor, {
      ...current,
      revision: 3,
      tiles: [...current.tiles, { ...body, id: "extra" }],
    }),
  ).toBe(false);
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
  for (const pos of [
    editor.state.doc.firstChild!.nodeSize,
    editor.state.doc.content.size - editor.state.doc.lastChild!.nodeSize,
  ]) {
    const insertion = stageView(editor, session, "between", pos);
    const split = session.snapshot(editor, insertion.doc, "between");
    expect(split.tiles).toEqual(session.snapshot(editor, editor.state.doc).tiles);
    expect(split.tiles[1]).toMatchObject({ id: source.id, markdown_text: source.markdown_text });
  }
  const middle = editor.state.doc.firstChild!.nodeSize + editor.state.doc.child(1).nodeSize;
  const insertion = stageView(editor, session, "inside", middle);
  expect(session.snapshot(editor, insertion.doc, "inside").tiles).toMatchObject([
    { markdown_text: "前言" },
    { id: source.id, markdown_text: "*原句*" },
    { split_from: source.id, markdown_text: "结论  \n依据" },
    { markdown_text: "后记" },
  ]);
  const edit = editor.state.tr.insertText("改", editor.state.doc.firstChild!.nodeSize + 1);
  const rewritten = session.snapshot(editor, edit.doc);
  expect(rewritten.tiles).toMatchObject([
    { id: session.base.tiles[0]!.id },
    { id: source.id, markdown_text: "结论  \n依据" },
    { id: session.base.tiles[2]!.id, markdown_text: "后记" },
  ]);
  const rest = edit.doc.child(0).nodeSize + edit.doc.child(1).nodeSize + 1;
  const all = session.snapshot(editor, edit.insertText("改", rest).doc);
  expect(all.tiles).toHaveLength(1);
  commit(session, all);
  expect(session.base.tiles[0]).not.toHaveProperty("authored_publication_version", "v1");
  editor.destroy();
});

test("多段模型正文仅手改中段时保留可由服务端复核的来源，和相邻人工正文隔开", () => {
  const source = { ...narrative, markdown_text: "甲。\n\n乙。\n\n丙。" };
  const { editor, session } = documentWith([source, body]);
  const edit = editor.state.tr.insertText("改", editor.state.doc.firstChild!.nodeSize + 1);
  expect(session.snapshot(editor, edit.doc).tiles).toMatchObject([
    { id: source.id, markdown_text: "甲。\n\n改乙。\n\n丙。" },
    { id: body.id, markdown_text: body.markdown_text },
  ]);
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
  const staged = stageView(editor, session, "pending", 0);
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
