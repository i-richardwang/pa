import { type BoardView, nextDocumentLayout, TILE_ROWS } from "@pa/server/console-protocol";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { usePinRunMutation, useUpdateBoardMutation } from "#/queries";
import type { ViewChoice } from "./AddArtifactDialog";
import { sameStyle } from "./chart_style";
import { DocumentSession } from "./document_session";
import { documentContent } from "./prose";

export type Insertion = { transaction: Transaction; key: string };
function metadata(board: BoardView) {
  return {
    title: board.title,
    description: board.description ?? "",
    chart_style: board.chart_style,
  };
}
type Metadata = ReturnType<typeof metadata>;
type Draft = { doc: Node; meta: Metadata };

function endComposition(editor: Editor) {
  return new Promise<void>((resolve) => {
    function finished() {
      editor.off("destroy", finished);
      requestAnimationFrame(() => resolve());
    }
    editor.once("destroy", finished);
    editor.view.dom.addEventListener("compositionend", finished, { once: true });
  });
}

/** One writer for the whole page. Normal receipts advance the base and its ID map,
 * never the selection or the history. */
export function useDocumentSync(board: BoardView) {
  const [session] = useState(() => new DocumentSession(board));
  const [meta, setMeta] = useState(() => metadata(board));
  const draft = useRef<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inserting, setInserting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [insertionError, setInsertionError] = useState<string | null>(null);
  const flight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { mutateAsync: save } = useUpdateBoardMutation();
  const { mutateAsync: pin } = usePinRunMutation();
  const ahead = board.revision > session.base.revision;
  const conflict = board.archived || (ahead && !busy);
  const receiveRevision = useCallback(
    (editor: Editor, next: BoardView) => {
      if (
        draft.current ||
        flight.current ||
        editor.isDestroyed ||
        editor.view.composing ||
        documentContent(editor) !== editor.state.doc
      )
        return;
      if (session.receiveRevision(editor, next)) setMeta(metadata(next));
    },
    [session],
  );
  useLayoutEffect(() => {
    if (!ahead) session.refreshAccess(board);
  }, [board, session, ahead]);
  useLayoutEffect(() => {
    if (conflict) clearTimeout(timer.current);
    return () => clearTimeout(timer.current);
  }, [conflict]);

  async function writeDraft(editor: Editor) {
    while (!editor.isDestroyed) {
      if (editor.view.composing) {
        await endComposition(editor);
        continue;
      }
      const writing = draft.current;
      if (!writing) return;
      const title = writing.meta.title.trim();
      if (!title) throw new Error("请填写报告标题");
      const description = writing.meta.description || null;
      const snapshot = session.snapshot(editor, writing.doc);
      const base = session.base;
      const patch = {
        ...(title !== base.title && { title }),
        ...(description !== (base.description ?? null) && { description }),
        ...(!sameStyle(writing.meta.chart_style, base.chart_style) && {
          chart_style: writing.meta.chart_style ?? null,
        }),
        ...(!session.unchanged(snapshot) && { tiles: snapshot.tiles }),
      };
      if (Object.keys(patch).length > 0) {
        const updated = await save({
          id: base.id,
          patch: { revision: base.revision, ...patch },
        });
        session.acknowledge(updated, snapshot.keys, writing.doc);
      }
      // A newer draft was typed while this request was in flight.
      if (draft.current !== writing) continue;
      draft.current = null;
      setDirty(false);
      return;
    }
  }

  async function writeView(editor: Editor, { transaction, key }: Insertion, choice: ViewChoice) {
    if (!transaction.before.eq(editor.state.doc)) throw new Error("正文已改变，请重新选择插入位置");
    const { tiles, keys, index } = session.snapshot(editor, transaction.doc, key);
    if (index === undefined) throw new Error("请重新选择插入位置");
    const { id, revision } = session.base;
    const updated =
      "artifact_id" in choice
        ? await save({
            id,
            patch: {
              revision,
              tiles: tiles.toSpliced(index, 0, {
                kind: "artifact",
                artifact_id: choice.artifact_id,
                layout: nextDocumentLayout(tiles, TILE_ROWS.standard),
              }),
            },
          })
        : await pin({
            ...choice,
            board: { kind: "existing", id, revision, document: { tiles, index } },
          });
    session.acknowledge(updated, keys, transaction.doc);
    if (!editor.isDestroyed)
      editor.view.dispatch(
        closeHistory(transaction).setMeta("preventUpdate", true).scrollIntoView(),
      );
  }

  async function flush(
    editor: Editor,
    view?: { insertion: Insertion; choice: ViewChoice },
  ): Promise<boolean> {
    clearTimeout(timer.current);
    while (flight.current) {
      const ok = await flight.current;
      if (!ok || (!view && !draft.current)) return ok;
    }
    if (editor.isDestroyed || conflict) return false;
    if (!view && !draft.current && !editor.view.composing) return true;
    async function commit() {
      setBusy(true);
      setError(null);
      try {
        await writeDraft(editor);
      } catch (reason) {
        clearTimeout(timer.current);
        setError(errorText(reason) ?? "保存失败，请重试");
        return false;
      }
      if (view && !editor.isDestroyed) {
        try {
          await writeView(editor, view.insertion, view.choice);
        } catch (reason) {
          setInsertionError(errorText(reason) ?? "插入视图失败，请重试");
          return false;
        }
      }
      return !editor.isDestroyed;
    }
    flight.current = commit().finally(() => {
      flight.current = null;
      setBusy(false);
    });
    return flight.current;
  }

  async function insert(editor: Editor, insertion: Insertion, choice: ViewChoice) {
    setInserting(true);
    setInsertionError(null);
    try {
      return await flush(editor, { insertion, choice });
    } finally {
      setInserting(false);
    }
  }

  function changed(editor: Editor, next?: Metadata, doc = documentContent(editor)) {
    const value = { doc, meta: next ?? draft.current?.meta ?? meta };
    if (next) setMeta(next);
    draft.current = value;
    setError(null);
    setDirty(true);
    clearTimeout(timer.current);
    if (!conflict) timer.current = setTimeout(() => void flush(editor), 850);
  }

  return {
    session,
    receiveRevision,
    changed,
    flush: (editor: Editor) => flush(editor),
    insert,
    inserting,
    insertionError,
    resetInsertion: () => setInsertionError(null),
    busy,
    dirty,
    error,
    meta,
    conflict,
    isCurrent: (snapshot: Metadata) => snapshot === (draft.current?.meta ?? meta),
  };
}
