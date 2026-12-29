import type { BoardEdit } from "./board_model";
import { MAX_BOARD_TEXT } from "@pa/server/console-protocol";
import type { Node } from "@tiptap/pm/model";
import { useEditor } from "@tiptap/react";
import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { Button, Form, isComposingKey } from "#/ui/index";
import { useEscape } from "#/shared/use_escape";
import { parseProse, ProseSurface, proseExtensions, serializeProse, useProseUpdate } from "./prose";

export function BlockEditor({
  initial,
  heading,
  pending,
  conflict,
  error,
  shared,
  onSubmit,
  onCancel,
  onView,
  onDraft,
}: {
  initial: string;
  heading: boolean;
  pending: boolean;
  conflict: boolean;
  error: string | null;
  shared: boolean;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel: () => void;
  onView?: () => void;
  onDraft: (draft?: BoardEdit) => void;
}): ReactElement {
  const [extensions] = useState(() => proseExtensions());
  const [text, setText] = useState(initial);
  const offerView = text ? undefined : onView;
  const [leaving, setLeaving] = useState(false);
  const start = useRef<Node | null>(null);
  const editor = useEditor({
    extensions,
    onBeforeCreate: ({ editor }) => {
      editor.options.content = {
        type: "doc",
        content: heading
          ? [{ type: "heading", attrs: { level: 2 } }]
          : initial
            ? parseProse(editor, initial)
            : [{ type: "paragraph" }],
      };
    },
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    onTransaction: useProseUpdate(!!offerView, (editor, doc) => {
      const original = start.current;
      // Markdown normalization alone must not change an untouched server-authored passage.
      setText(
        original && doc.eq(original) ? initial : serializeProse(editor, doc.toJSON().content ?? []),
      );
    }),
  });
  useLayoutEffect(() => {
    if (!editor) return;
    start.current = editor.state.doc;
    editor.commands.focus("end", { scrollIntoView: false });
    editor.view.dom.scrollIntoView?.({ block: "nearest" });
  }, [editor]);
  useLayoutEffect(() => {
    editor?.setEditable(!pending && !leaving, false);
  }, [editor, pending, leaving]);

  const empty = !text.trim() || editor?.isEmpty;
  const tooLong = text.length > MAX_BOARD_TEXT;
  const submitted = useRef<Promise<boolean> | null>(null);
  const dirty = text !== initial;
  useLayoutEffect(() => {
    if (!dirty) return;
    onDraft({ save: async () => submitted.current ?? false });
    return () => onDraft();
  }, [dirty, onDraft]);

  function cancel() {
    if (pending) return;
    if (dirty) setLeaving(true);
    else onCancel();
  }
  function resume() {
    setLeaving(false);
    editor?.commands.focus(undefined, { scrollIntoView: false });
  }
  useEscape(true, () => {
    if (leaving) resume();
    else cancel();
  });

  if (!editor) return <div className="h-24" />;
  return (
    <Form
      aria-label={initial ? "编辑文本" : "添加文本"}
      className="flex min-w-0 flex-col gap-2 rounded-xl bg-page px-3 py-2 ring-1 ring-line focus-within:ring-chart-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !empty && !leaving && !conflict && !tooLong)
          submitted.current = onSubmit(text);
      }}
      onKeyDownCapture={(event) => {
        if (
          !isComposingKey(event.nativeEvent) &&
          !editor.view.composing &&
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey)
        ) {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.requestSubmit();
        }
      }}
    >
      <div className="max-h-[50svh] overflow-y-auto">
        <ProseSurface editor={editor} onView={offerView} />
      </div>
      {tooLong ? (
        <p role="alert" className="text-xs text-negative">
          文字超过 {MAX_BOARD_TEXT} 字，请拆分后再保存。
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-negative">
          {error}
        </p>
      ) : null}
      {shared ? (
        <p className="text-micro text-secondary">团队成员都能看到原文，文字不会随数据权限裁剪。</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        {leaving ? (
          <>
            <p role="alert" className="mr-auto text-xs text-secondary">
              这段文字还没有保存
            </p>
            <Button size="xs" onClick={onCancel} variant="tertiary">
              放弃修改
            </Button>
            <Button size="xs" autoFocus onClick={resume} variant="primary">
              继续编辑
            </Button>
          </>
        ) : (
          <>
            <Button
              size="xs"
              className="ml-auto"
              variant="tertiary"
              disabled={pending}
              onClick={cancel}
            >
              取消
            </Button>
            <Button
              size="xs"
              variant="primary"
              type="submit"
              title="保存（⌘ / Ctrl + Enter）"
              loading={pending}
              disabled={empty || conflict || tooLong}
            >
              保存
            </Button>
          </>
        )}
      </div>
    </Form>
  );
}
