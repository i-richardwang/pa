import { ChartStyleProvider, type ChartStyle } from "@pa/result-view";
import { ChartStylePicker } from "./ChartStylePicker";
import { sameStyle } from "./chart_style";
import type { BoardView } from "@pa/server/console-protocol";
import { TextSelection } from "@tiptap/pm/state";
import { undoDepth, redoDepth } from "@tiptap/pm/history";
import type { Editor } from "@tiptap/core";
import { useEditor, useEditorState } from "@tiptap/react";
import {
  CheckIcon,
  CloudCheckIcon,
  CloudOffIcon,
  CloudUploadIcon,
  PlusIcon,
  Redo2Icon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";
import { randomUuid } from "#/lib/uuid";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation } from "#/queries";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  HeaderTextAction,
  toastManager,
  useSetTitlebarActions,
  ConfirmDialog,
  Spinner,
  Toolbar,
  ToolbarButton,
} from "#/ui/index";
import { AddArtifactDialog } from "./AddArtifactDialog";
import { BoardMasthead } from "./BoardMasthead";
import { BoardNotice } from "./BoardNotices";
import type { BoardEdit, BoardViewport } from "./board_model";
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

function SaveStatus({
  busy,
  dirty,
  conflict,
  error,
}: Pick<ReturnType<typeof useDocumentSync>, "busy" | "dirty" | "conflict" | "error">) {
  const label = conflict
    ? dirty
      ? "保存暂停"
      : "版本已变更"
    : busy
      ? "正在保存…"
      : error
        ? "保存失败"
        : dirty
          ? "未保存"
          : "已保存";
  const Icon = conflict || error ? CloudOffIcon : dirty ? CloudUploadIcon : CloudCheckIcon;
  return (
    <span
      role="status"
      title={label}
      className="@sm/page:mr-1 inline-flex w-4 shrink-0 items-center justify-end gap-1.5 whitespace-nowrap text-caption text-secondary @lg/page:w-24"
    >
      {busy && !conflict ? (
        <Spinner size="sm" aria-hidden />
      ) : (
        <Icon aria-hidden className="size-4 shrink-0" />
      )}
      <span className="@max-lg/page:sr-only">{label}</span>
    </span>
  );
}

export default function DocumentEditor({
  board,
  heading,
  viewport,
  watermark,
  children,
  onDraft,
  onDone,
  focusTile,
  insertFirst,
  restorePosition,
}: {
  board: BoardView;
  heading: Ref<HTMLHeadingElement>;
  viewport: BoardViewport;
  watermark: string | null;
  children: ReactNode;
  onDraft: (draft?: BoardEdit) => void;
  onDone: () => void;
  focusTile?: string;
  insertFirst: boolean;
  restorePosition: () => number | undefined;
}) {
  const sync = useDocumentSync(board);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const { session, busy, conflict, meta, receiveRevision } = sync;
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const [preview, setPreview] = useState<ChartStyle | null>(null);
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
      const top = restorePosition();
      if (top !== undefined && target === "start") {
        const left = editor.view.dom.getBoundingClientRect().left;
        target = editor.view.posAtCoords({ left: left + 4, top: top + 32 })?.pos ?? "start";
      }
      if (target !== "start") {
        // A hit on a chart can land between blocks. Resolve to an actual text cursor.
        const point = editor.state.doc.resolve(target);
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.between(point, point)));
      }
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
  // A local preview coexists with incoming prose, but cannot overwrite a competing style.
  const styleConflict = preview !== null && !sameStyle(session.base.chart_style, board.chart_style);
  useLayoutEffect(() => {
    if (conflict && editor && !held && !insertion && !styleConflict) receiveRevision(editor, board);
  }, [board, conflict, editor, held, insertion, styleConflict, receiveRevision]);
  useLayoutEffect(() => {
    if (!held) return;
    onDraft({ save: () => leave.current() });
    return () => onDraft();
  }, [held, onDraft]);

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
  useEscape(!preview && !insertion && !discard && !busy && !conflict, () => void done());

  function addView(active: Editor, after?: number) {
    if (conflict) return;
    try {
      // Capture the selection in the same event that requested the view. The modal owns
      // focus immediately, even if the previous edit is still being acknowledged.
      dismissCommand(active);
      const key = randomUuid();
      const transaction = stageView(active, session, key, after);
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
        chart_style: meta.chart_style,
        layout_mode: "document",
        preset: session.base.preset,
        visibility: "private",
        tiles: tiles.map(({ id, ...tile }) => {
          if (tile.kind === "retain") throw new Error("草稿中有不可用视图，无法完整复制");
          if (tile.kind !== "markdown") return tile;
          const { markdown_text, kind, layout } = tile;
          return { markdown_text, kind, layout, copy_of: id };
        }),
      });
      toastManager.add({ type: "success", title: `已另存到看板列表：${result.title}` });
      if (editor.state.doc === snapshot && sync.isCurrent(meta)) onDone();
    } catch (reason) {
      setProblem(errorText(reason));
    }
  }

  useSetTitlebarActions(
    <div className="flex items-center gap-0.5 @sm/page:gap-1">
      <SaveStatus busy={busy} dirty={sync.dirty} conflict={conflict} error={sync.error} />
      <Toolbar aria-label="正文历史" className="@sm/page:mr-1 shadow-control">
        <ToolbarButton
          label="撤销"
          icon={<Undo2Icon />}
          disabled={!history?.undo}
          onClick={() => editor?.chain().focus().undo().run()}
        />
        <ToolbarButton
          label="重做"
          icon={<Redo2Icon />}
          disabled={!history?.redo}
          onClick={() => editor?.chain().focus().redo().run()}
        />
      </Toolbar>
      <ChartStylePicker
        saved={meta.chart_style}
        preview={preview}
        onPreview={setPreview}
        disabled={!editor || sync.inserting}
        conflict={conflict}
        onApply={(style) =>
          editor &&
          sync.changed(editor, { ...meta, chart_style: sameStyle(style) ? undefined : style })
        }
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
        aria-label="完成"
        title="完成"
        className="@max-sm/page:w-8 @max-sm/page:px-0 @max-sm/page:pointer-coarse:w-9"
        disabled={!editor || copy.isPending || (conflict && sync.dirty)}
        onClick={() => void done()}
      >
        <CheckIcon className="size-4 @sm/page:hidden" />
        <span className="@max-sm/page:hidden">完成</span>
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
          titleRef,
          onTitle: (title) => editor && sync.changed(editor, { ...meta, title }),
          onDescription: (description) => editor && sync.changed(editor, { ...meta, description }),
          onEnter: () => editor?.commands.focus("start"),
        }}
      >
        {children}
      </BoardMasthead>
      <div className="sticky top-0 z-20 bg-page pb-3 empty:hidden">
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
                  disabled={copy.isPending}
                  size="xs"
                  variant="tertiary"
                  onClick={() => (sync.dirty ? setDiscard(true) : onDone())}
                >
                  {board.archived ? (sync.dirty ? "放弃修改" : "退出编辑") : "查看最新版本"}
                </Button>
              </>
            }
          >
            {board.archived
              ? sync.dirty
                ? "报告已归档。未保存的修改仅保留在本页。"
                : "报告已归档。"
              : sync.dirty
                ? "其他位置已更新。未保存的修改仅保留在本页。"
                : "其他位置已更新，请重新打开最新版本。"}
            {problem && <span className="block">{problem}</span>}
          </BoardNotice>
        ) : !insertion && (problem || sync.error) ? (
          <BoardNotice
            action={
              problem ? (
                <Button size="xs" variant="tertiary" onClick={() => setProblem(null)}>
                  关闭
                </Button>
              ) : (
                <>
                  <Button size="xs" variant="tertiary" onClick={() => setDiscard(true)}>
                    放弃修改
                  </Button>
                  {meta.title.trim() ? (
                    <Button size="xs" onClick={() => editor && void sync.flush(editor)}>
                      重试
                    </Button>
                  ) : (
                    <Button size="xs" onClick={() => titleRef.current?.focus()}>
                      填写标题
                    </Button>
                  )}
                </>
              )
            }
          >
            {problem ?? sync.error}
          </BoardNotice>
        ) : null}
      </div>
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        onConfirm={onDone}
        title="放弃未保存的修改？"
        description="本页草稿将被丢弃，已保存的内容不受影响。"
        variant="danger"
        confirmLabel="放弃修改"
      />
      {editor && (
        <ChartStyleProvider style={preview ?? meta.chart_style}>
          <DocumentContext value={{ session, viewport, board }}>
            <ProseSurface editor={editor} onView={(after) => addView(editor, after)} />
          </DocumentContext>
        </ChartStyleProvider>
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
