import { ArrowDownIcon, ArrowUpIcon, EllipsisIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { type ReactElement, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  ListSegment,
  ListSegmentGroup,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  PopupSection,
  Textarea,
  TextMarkdown,
} from "#/ui/index";
import { TileShell, tileActionTriggerClass } from "./TileShell";

type TextTileProps = {
  text: string;
  editing: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onChangeText: (text: string) => void;
  onRemove?: () => void;
};

export function TextTile({
  text,
  editing,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onChangeText,
  onRemove,
}: TextTileProps): ReactElement {
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState(text);
  const [editorMode, setEditorMode] = useState<"write" | "preview">("write");
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

  const hasUnsavedText = editorOpen && editorDraft !== text;

  function openEditor(): void {
    setEditorDraft(text);
    setEditorMode("write");
    setEditorOpen(true);
  }

  function requestCloseEditor(): void {
    if (editorDraft !== text) {
      setDiscardConfirmOpen(true);
      return;
    }
    setEditorOpen(false);
  }

  function confirmDiscard(): void {
    setDiscardConfirmOpen(false);
    setEditorDraft(text);
    setEditorOpen(false);
  }

  function commitEditor(): void {
    onChangeText(editorDraft);
    setEditorOpen(false);
  }

  return (
    <>
      <TileShell
        actions={
          editing ? (
            <>
              <Button
                aria-label="编辑文本"
                className={tileActionTriggerClass}
                onClick={openEditor}
                size="icon-xs"
                variant="tertiary"
              >
                <PencilIcon aria-hidden="true" />
              </Button>
              <Button
                aria-label="上移瓦片"
                className={tileActionTriggerClass}
                disabled={!canMoveUp}
                onClick={onMoveUp}
                size="icon-xs"
                variant="tertiary"
              >
                <ArrowUpIcon aria-hidden="true" />
              </Button>
              <Button
                aria-label="下移瓦片"
                className={tileActionTriggerClass}
                disabled={!canMoveDown}
                onClick={onMoveDown}
                size="icon-xs"
                variant="tertiary"
              >
                <ArrowDownIcon aria-hidden="true" />
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      aria-label="瓦片操作"
                      className={tileActionTriggerClass}
                      size="icon-xs"
                      variant="tertiary"
                    />
                  }
                >
                  <EllipsisIcon aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={openEditor}>
                    <PencilIcon aria-hidden="true" />
                    编辑文本
                  </MenuItem>
                  <MenuItem disabled={!canMoveUp} onClick={onMoveUp}>
                    <ArrowUpIcon aria-hidden="true" />
                    上移
                  </MenuItem>
                  <MenuItem disabled={!canMoveDown} onClick={onMoveDown}>
                    <ArrowDownIcon aria-hidden="true" />
                    下移
                  </MenuItem>
                  {onRemove ? (
                    <PopupSection>
                      <MenuItem onClick={onRemove}>
                        <Trash2Icon aria-hidden="true" />
                        从看板移除
                      </MenuItem>
                    </PopupSection>
                  ) : null}
                </MenuPopup>
              </Menu>
            </>
          ) : undefined
        }
        affordance={editing ? "pinned" : "hover"}
        title={<span className="text-secondary">文本说明</span>}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          {editing && !text.trim() ? (
            <button
              className="pa-focus flex h-full min-h-16 w-full cursor-pointer items-center justify-center rounded-lg border border-dashed border-trans-10 text-secondary text-xs transition-colors hover:border-trans-15 hover:bg-trans-2 hover:text-primary"
              data-dontdrag=""
              onClick={openEditor}
              type="button"
            >
              点击编写 Markdown 说明…
            </button>
          ) : (
            <TextMarkdown md={text} />
          )}
        </div>
      </TileShell>

      <Dialog
        disablePointerDismissal={hasUnsavedText}
        onOpenChange={(next, details) => {
          if (next) return;
          if (editorDraft !== text) {
            details.cancel();
            setDiscardConfirmOpen(true);
            return;
          }
          setEditorOpen(false);
        }}
        open={editorOpen}
      >
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>编辑文本卡片</DialogTitle>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <ListSegmentGroup label="编辑模式">
                <ListSegment
                  onClick={() => setEditorMode("write")}
                  selected={editorMode === "write"}
                >
                  编写
                </ListSegment>
                <ListSegment
                  onClick={() => setEditorMode("preview")}
                  selected={editorMode === "preview"}
                >
                  预览
                </ListSegment>
              </ListSegmentGroup>
              <span className="text-tertiary text-2xs tabular-nums">
                {editorDraft.length} / 30000
              </span>
            </div>

            {editorMode === "write" ? (
              <Textarea
                aria-label="Markdown 文本内容"
                className="min-h-48"
                maxLength={30000}
                onChange={(event) => setEditorDraft(event.target.value)}
                placeholder="输入说明内容，支持 Markdown"
                value={editorDraft}
              />
            ) : (
              <div className="min-h-48 rounded-lg border border-trans-10 bg-surface-tertiary p-4">
                <TextMarkdown md={editorDraft} />
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={requestCloseEditor} variant="tertiary">
              取消
            </Button>
            <Button onClick={commitEditor} variant="primary">
              确定
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setDiscardConfirmOpen(false);
        }}
        open={discardConfirmOpen}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的文本修改？</AlertDialogTitle>
            <AlertDialogDescription>
              你对这张文本卡片的修改尚未应用，关闭将丢失这些改动。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>继续编辑</AlertDialogClose>
            <AlertDialogClose
              render={<Button onClick={confirmDiscard} variant="primary-destructive" />}
            >
              放弃修改
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
