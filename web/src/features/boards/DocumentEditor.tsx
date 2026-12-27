import type { BoardView } from "@pa/server/console-protocol";
import { undoDepth, redoDepth } from "@tiptap/pm/history";
import type { Editor } from "@tiptap/core";
import { useEditor, useEditorState } from "@tiptap/react";
import { PlusIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";
import { randomUuid } from "#/lib/uuid";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation } from "#/queries";
import { useEscape } from "#/shared/use_escape";
import { Button, HeaderTextAction, Magpie, toastManager, useSetTitlebarActions } from "#/ui/index";
import { AddArtifactDialog } from "./AddArtifactDialog";
import { BoardMasthead } from "./BoardMasthead";
import { BoardNotice } from "./BoardNotices";
import type { BoardViewport } from "./board_model";
import { DocumentContext, documentNodes, stageView } from "./DocumentView";
import { DOCUMENT_EDITOR_GRID } from "./document_layout";
import {
  dismissCommand,
  documentContent,
  proseExtensions,
  ProseSurface,
  useProseUpdate,
} from "./prose";
import { type Insertion, useDocumentSync } from "./use_document_sync";

export default function DocumentEditor({
  board,
  heading,
  viewport,
  watermark,
  children,
  onDirty,
  onDone,
  focusTile,
  insertFirst,
}: {
  board: BoardView;
  heading: Ref<HTMLHeadingElement>;
  viewport: BoardViewport;
  watermark: string | null;
  children: ReactNode;
  onDirty?: (dirty: boolean, save?: () => Promise<boolean>) => void;
  onDone: () => void;
  focusTile?: string;
  insertFirst: boolean;
}) {
  const sync = useDocumentSync(board);
  const { session, busy, conflict, meta } = sync;
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const [discard, setDiscard] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const copy = useCreateBoardMutation();
  const [extensions] = useState(() => [
    ...proseExtensions(true),
    ...documentNodes(session, (title) => toastManager.add({ type: "error", title })),
  ]);
  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: DOCUMENT_EDITOR_GRID },
    },
    onBeforeCreate: ({ editor }) => {
      editor.options.content = session.load(editor);
    },
    onCreate: ({ editor }) => {
      if (insertFirst) return addView(editor, 0);
      let target: number | "start" = "start";
      if (focusTile)
        editor.state.doc.forEach((node, pos) => {
          if (target === "start" && node.attrs.origin === focusTile) target = pos + 1;
        });
      // The heading is already interactive while Tiptap mounts. Respect a click there.
      if (document.activeElement?.matches("textarea,input")) return;
      if (target !== "start") editor.commands.setTextSelection(target);
      editor.view.focus();
      if (focusTile) editor.commands.scrollIntoView();
    },
    onTransaction: useProseUpdate(true, (editor, doc) => sync.changed(editor, undefined, doc)),
  });
  const leave = useRef<() => Promise<boolean>>(async () => false);
  useLayoutEffect(() => {
    leave.current = async () => (editor ? sync.flush(editor) : false);
  });
  const held = busy || sync.dirty;
  useLayoutEffect(() => {
    onDirty?.(held, () => leave.current());
    return () => onDirty?.(false);
  }, [held, onDirty]);

  const history = useEditorState({
    editor,
    selector: ({ editor }) => ({
      undo: !!editor && undoDepth(editor.state) > 0,
      redo: !!editor && redoDepth(editor.state) > 0,
    }),
  });

  async function done() {
    if (editor && (conflict ? !sync.dirty : await sync.flush(editor))) onDone();
  }
  useEscape(!insertion && !discard && !busy && !conflict, () => void done());

  function addView(active: Editor, after?: number) {
    if (conflict) return;
    try {
      // Capture the selection in the same event that requested the view. The modal owns
      // focus immediately, even if the previous edit is still being acknowledged.
      dismissCommand(active);
      const key = randomUuid();
      const transaction = stageView(active, key, after);
      setProblem(null);
      sync.resetInsertion();
      setInsertion({ transaction, key });
    } catch (reason) {
      setProblem(errorText(reason));
    }
  }

  async function saveCopy() {
    if (!editor) return;
    try {
      const snapshot = editor.state.doc;
      const { tiles } = session.snapshot(editor, documentContent(editor));
      const result = await copy.mutateAsync({
        title: `${meta.title.slice(0, 190)} · 草稿副本`,
        description: meta.description,
        layout_mode: "document",
        preset: session.base.preset,
        visibility: "private",
        tiles: tiles.map(({ id, ...tile }) => {
          if (tile.kind === "retain") throw new Error("草稿中有不可用视图，无法完整复制");
          return tile.kind === "markdown" ? { ...tile, copy_of: id } : tile;
        }),
      });
      toastManager.add({ type: "success", title: `已另存到看板列表：${result.title}` });
      if (editor.state.doc === snapshot && sync.isCurrent(meta)) onDone();
    } catch (reason) {
      setProblem(errorText(reason));
    }
  }

  useSetTitlebarActions(
    <div className="flex items-center gap-1" data-titlebar="alone">
      <span className="text-caption text-secondary @max-lg/page:sr-only" role="status">
        {busy ? "正在保存…" : sync.dirty ? "未保存" : ""}
      </span>
      <HeaderTextAction
        aria-label="撤销"
        title="撤销"
        disabled={!history?.undo}
        icon={<Undo2Icon />}
        onClick={() => editor?.chain().focus().undo().run()}
      />
      <HeaderTextAction
        aria-label="重做"
        title="重做"
        disabled={!history?.redo}
        icon={<Redo2Icon />}
        onClick={() => editor?.chain().focus().redo().run()}
      />
      <HeaderTextAction
        compact
        icon={<PlusIcon />}
        aria-label="添加视图"
        disabled={!editor || conflict}
        onClick={() => editor && addView(editor)}
      >
        添加视图
      </HeaderTextAction>
      <HeaderTextAction
        variant="primary"
        disabled={!editor || copy.isPending || (conflict && sync.dirty)}
        onClick={() => void done()}
      >
        完成
      </HeaderTextAction>
    </div>,
  );
  return (
    <>
      <BoardMasthead
        board={board}
        heading={heading}
        watermark={watermark}
        latest={viewport.latest}
        editor={{
          ...meta,
          onTitle: (title) => editor && sync.changed(editor, { ...meta, title }),
          onDescription: (description) => editor && sync.changed(editor, { ...meta, description }),
          onEnter: () => editor?.commands.focus("start"),
        }}
      >
        {children}
      </BoardMasthead>
      {conflict ? (
        <BoardNotice
          action={
            <>
              {sync.dirty && (
                <Button size="xs" loading={copy.isPending} onClick={() => void saveCopy()}>
                  另存私人副本
                </Button>
              )}
              <Button
                size="xs"
                variant="tertiary"
                onClick={() => (sync.dirty ? setDiscard(true) : onDone())}
              >
                查看最新版本
              </Button>
            </>
          }
        >
          {board.archived
            ? sync.dirty
              ? "报告已归档，本页的修改尚未保存。"
              : "报告已归档。"
            : sync.dirty
              ? "其他位置已更新，本页草稿未覆盖新版本。"
              : "其他位置已更新，请重新打开最新版本。"}
          {problem}
        </BoardNotice>
      ) : !insertion && (problem || sync.error) ? (
        <BoardNotice
          action={
            <>
              <Button size="xs" variant="tertiary" onClick={() => setDiscard(true)}>
                放弃修改
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  setProblem(null);
                  if (editor) void sync.flush(editor);
                }}
              >
                重试
              </Button>
            </>
          }
        >
          {problem ?? sync.error}
        </BoardNotice>
      ) : null}
      <Magpie.ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        onConfirm={onDone}
        title="放弃未保存的修改？"
        description="本页草稿将被丢弃，已保存的内容不受影响。"
        variant="danger"
        confirmLabel="放弃修改"
      />
      {editor && (
        <DocumentContext value={{ session, viewport, board }}>
          <ProseSurface editor={editor} onView={(after) => addView(editor, after)} />
        </DocumentContext>
      )}
      <AddArtifactDialog
        board={session.base}
        open={!!insertion}
        onPick={async (choice) => {
          if (!editor || !insertion || conflict) return;
          if (await sync.insert(editor, insertion, choice)) {
            setInsertion(null);
            editor.commands.focus();
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setInsertion(null);
            setProblem(null);
            editor?.commands.focus();
          }
        }}
        pending={sync.inserting}
        disabled={conflict}
        error={
          conflict ? "报告已更新，请先关闭弹窗核对最新版本。" : (sync.insertionError ?? sync.error)
        }
      />
    </>
  );
}
