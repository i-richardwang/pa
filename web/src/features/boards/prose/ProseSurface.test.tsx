import { expect, mock, test } from "bun:test";
import { installHappyDom } from "../../../../tests/happy_dom";

test("中文合成输入时不接管按键，确认斜杠命令后光标仍停留在原来的文字之间", async () => {
  const restore = installHappyDom();
  const { Editor } = await import("@tiptap/core");
  const { render, within, act, fireEvent, cleanup } = await import("@testing-library/react/pure");
  const { ProseSurface, proseExtensions, documentContent } = await import("./index");
  const onView = mock(() => {});
  const editor = new Editor({ extensions: proseExtensions(), content: "<p>分组对照</p>" });
  try {
    await act(async () => {
      render(<ProseSurface editor={editor} onView={onView} />);
    });
    const page = within(document.body);
    const field = page.getByRole("textbox");
    await act(async () => {
      editor.view.focus();
      editor.commands.setTextSelection(3);
      editor.commands.insertContent("／");
    });
    expect(documentContent(editor).textContent).toBe("分组对照");
    const ime = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      keyCode: 229,
      isComposing: true,
    });
    await act(async () => {
      fireEvent.compositionStart(field);
      field.dispatchEvent(ime);
      fireEvent.compositionEnd(field);
    });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", keyCode: 229, isComposing: false });
    });
    expect(onView).not.toHaveBeenCalled();
    expect(page.getByRole("menuitem", { name: "数据视图" })).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onView).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe("分组对照");
    expect(editor.state.selection.from).toBe(3);
  } finally {
    cleanup();
    editor.destroy();
    await restore();
  }
});

test("纯文本粘贴可以导入 Markdown 表格和标题，整次粘贴可一次撤销", async () => {
  const restore = installHappyDom();
  const { Editor } = await import("@tiptap/core");
  const { proseExtensions } = await import("./schema");
  const editor = new Editor({ extensions: proseExtensions(), content: "<p></p>" });
  try {
    const markdown = "## 季度对比\n\n| 季度 | 人数 |\n| --- | ---: |\n| Q2 | 10 |";
    const data = new window.DataTransfer();
    data.setData("text/plain", markdown);
    editor.view.pasteText(markdown, new window.ClipboardEvent("paste", { clipboardData: data }));
    expect(editor.state.doc.children.map((node) => node.type.name)).toEqual(["heading", "table"]);
    editor.commands.undo();
    expect(editor.isEmpty).toBe(true);
  } finally {
    editor.destroy();
    await restore();
  }
});

test("删除原有文字或移动光标不会激活旧斜杠，键入的命令在光标离开时成为正文", async () => {
  const restore = installHappyDom();
  const { Editor } = await import("@tiptap/core");
  const { proseExtensions, documentContent } = await import("./index");
  const editor = new Editor({ extensions: proseExtensions(), content: "<p>产品/线数据</p>" });
  try {
    editor.commands.setTextSelection(5);
    editor.commands.deleteRange({ from: 4, to: 5 });
    expect(documentContent(editor).textContent).toBe("产品/数据");
    editor.commands.setTextSelection(1);
    editor.commands.insertContent("/");
    editor.commands.insertContent("图");
    expect(documentContent(editor).textContent).toBe("产品/数据");
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(documentContent(editor).textContent).toBe("/图产品/数据");
    editor.chain().setTextSelection(1).insertContent("/").setMeta("preventUpdate", true).run();
    expect(documentContent(editor).textContent).toBe("//图产品/数据");
  } finally {
    editor.destroy();
    await restore();
  }
});
