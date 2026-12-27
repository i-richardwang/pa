import { expect, test } from "bun:test";
import { Editor, Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TextMarkdown } from "#/ui/kit/text_markdown";
import { parseProse, proseExtensions, serializeProse } from "./schema";

function prose(document = false) {
  return new Editor({
    element: null,
    content: { type: "doc", content: [{ type: "paragraph" }] },
    extensions: document
      ? [...proseExtensions(true), Node.create({ name: "viewBlock", group: "view", atom: true })]
      : proseExtensions(),
  });
}

test("看板和报告共用文字格式，视图只能作为报告的顶层块", () => {
  const grid = prose();
  const doc = prose(true);
  expect(grid.schema.nodes.viewBlock).toBeUndefined();
  const view = doc.schema.nodes.viewBlock!.create();
  const body = doc.schema.nodes.paragraph!.create();
  expect(() => doc.schema.topNodeType.createChecked(null, [body, view, body])).not.toThrow();
  expect(() => doc.schema.nodes.blockquote!.createChecked(null, [view])).toThrow();
  const md =
    "## 一、趋势\n\n**增长** 与 ~~下降~~\n\n- 列表\n- 持续观察\n\n|名称|值|\n|---|---:|\n|指标 A|20|";
  const blocks = parseProse(grid, md);
  expect(blocks.map((n) => n.type)).toEqual(["heading", "paragraph", "bulletList", "table"]);
  const restored = parseProse(doc, serializeProse(grid, blocks));
  expect(restored).toEqual(blocks);
  expect(() => doc.schema.nodeFromJSON({ type: "doc", content: restored }).check()).not.toThrow();
  grid.destroy();
  doc.destroy();
});

test("编辑时原生 HTML 保留字面文本，图片仅为占位，链接沿用阅读态过滤", () => {
  const editor = prose();
  const blocks = parseProse(
    editor,
    "<em>原文</em>\n\n![海报](https://example.com/pixel)\n\n[跳转](javascript:hello) 和 [安全链接](https://example.com)",
  );
  const doc = editor.schema.nodeFromJSON({ type: "doc", content: blocks });
  expect(() => doc.check()).not.toThrow();
  expect(doc.textContent).toContain("<em>原文</em>");
  expect(doc.textContent).toContain("[图片：海报]");
  expect(doc.textContent).toContain("跳转");
  const md = serializeProse(editor, blocks);
  expect(md).not.toContain("javascript:");
  expect(md).not.toContain("pixel");
  expect(md).toContain("[安全链接](https://example.com)");
  editor.destroy();
});

test("只有链接定义的旧段落也能编辑，不会在载入时消失", () => {
  const editor = prose();
  const md = "[指标]: https://example.com";
  const doc = editor.schema.nodeFromJSON({ type: "doc", content: parseProse(editor, md) });
  expect(doc.textContent).toBe(md);
  editor.destroy();
});

test("旧空结构可放置光标，新稿不存空标题、引用、列表标记或一串空段落", () => {
  const editor = prose();
  for (const raw of [
    ">",
    "> >",
    "-",
    "##",
    "1.",
    "- [x] ",
    "1.\n2.",
    "~~~",
    "##\n\n>\n\n-",
    "\n\n\n\n",
  ]) {
    const nodes = parseProse(editor, raw);
    const doc = editor.schema.nodeFromJSON({ type: "doc", content: nodes });
    doc.check();
    expect(doc.resolve(0).nodeAfter).not.toBeNull();
    expect(TextSelection.atStart(doc)).toBeInstanceOf(TextSelection);
    expect(serializeProse(editor, nodes)).toBe("");
  }
  expect(parseProse(editor, ">")).toEqual([
    { type: "blockquote", content: [{ type: "paragraph" }] },
  ]);
  expect(serializeProse(editor, parseProse(editor, "- 甲\n-\n- 乙\n\n##\n\n>\n\n---"))).toBe(
    "- 甲\n- 乙\n\n---",
  );
  editor.destroy();
});

test("段落中的字面符号保持文字，读写两端不会变成列表、标题或强调", () => {
  const editor = prose();
  for (const text of [
    "# 需要说明",
    "- 预估 20%",
    "*应当保留*",
    "**原样**",
    "1. 金额",
    "2) 说明",
    "+ 一项",
    "---",
    "    缩进",
    "#",
    "-",
    "*",
    "正文\n===",
  ]) {
    const nodes = [{ type: "paragraph", content: [{ type: "text", text }] }];
    const md = serializeProse(editor, nodes);
    expect(parseProse(editor, md)).toEqual(nodes);
    const html = renderToStaticMarkup(createElement(TextMarkdown, { md }));
    expect(html).toMatch(/<p(?:\s|>)/);
    expect(html).not.toMatch(/<(h[1-6]|hr|ul|ol|strong|em|pre)(?:\s|>)/);
    expect(html).toContain(text);
  }
  editor.destroy();
});

test("真实任务、缩进层次、表格空格位与分隔线仍能往返", () => {
  const editor = prose(true);
  const raw =
    "## 月报\n\n- [x] 已核对\n- [ ] 待复核\n\n- 重点\n  - 关注\n- 记录\n\n| 指标 | 值 |\n| :--- | ---: |\n| 年 | |\n| 月 | -2% |\n\n---";
  const nodes = parseProse(editor, raw);
  expect(nodes.map((n) => n.type)).toEqual([
    "heading",
    "taskList",
    "bulletList",
    "table",
    "horizontalRule",
  ]);
  expect(parseProse(editor, serializeProse(editor, nodes))).toEqual(nodes);
  editor.destroy();
});

test("无法构成文档的解析结果降级成整段原文", () => {
  const editor = prose();
  editor.markdown!.parse = () => ({ type: "doc", content: [{ type: "notInSchema" }] });
  expect(parseProse(editor, "**原文**")).toEqual([
    { type: "paragraph", content: [{ type: "text", text: "**原文**" }] },
  ]);
  editor.destroy();
});
