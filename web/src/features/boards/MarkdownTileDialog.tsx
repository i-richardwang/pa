import {
  type FormEvent,
  type ReactElement,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertTitle,
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Form,
  Textarea,
} from "#/ui/index";
import { BoardProse } from "./BoardText";

/** Writes one text beside its preview. Text that is not saved is never dropped without asking. */
export function MarkdownTileDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialText: string;
  pending: boolean;
  error: string | null;
  onSubmit: (text: string) => void;
}): ReactElement {
  const unsaved = useRef(false);
  const [leaving, setLeaving] = useState(false);
  function close(): void {
    unsaved.current = false;
    setLeaving(false);
    onOpenChange(false);
  }
  return (
    <Dialog
      onOpenChange={(next) => {
        if (form.pending) return;
        if (next) onOpenChange(next);
        else if (unsaved.current) setLeaving(true);
        else close();
      }}
      open={open}
    >
      <DialogPopup className="sm:max-w-3xl" closeProps={{ disabled: form.pending }}>
        {open ? (
          <MarkdownForm
            {...form}
            leaving={leaving}
            onDiscard={close}
            onStay={() => setLeaving(false)}
            unsaved={unsaved}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function MarkdownForm({
  initialText,
  pending,
  error,
  unsaved,
  leaving,
  onSubmit,
  onStay,
  onDiscard,
}: {
  initialText: string;
  pending: boolean;
  error: string | null;
  /** Whether closing now would lose text. */
  unsaved: RefObject<boolean>;
  /** Someone tried to close the dialog over such text. */
  leaving: boolean;
  onSubmit: (text: string) => void;
  onStay: () => void;
  onDiscard: () => void;
}): ReactElement {
  const fieldId = useId();
  const [text, setText] = useState(initialText);
  useEffect(() => {
    unsaved.current = text.trim() !== initialText.trim();
    return () => {
      unsaved.current = false;
    };
  }, [text, initialText, unsaved]);

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (text.trim() && !pending) onSubmit(text.trim());
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initialText ? "编辑文本" : "添加文本"}</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={handleSubmit}>
        <DialogPanel className="flex flex-col gap-3">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          {/* 两栏各自滚动，长文编辑时标签与预览始终对得上。 */}
          <div className="grid gap-x-8 gap-y-4 sm:h-[min(28rem,55vh)] sm:grid-cols-2">
            <div className="flex min-h-0 min-w-0 flex-col gap-2">
              <label className="text-2xs text-tertiary" htmlFor={fieldId}>
                内容（支持 Markdown）
              </label>
              <Textarea
                autoFocus
                className="min-h-0 flex-1 text-sm leading-6 max-sm:max-h-[40vh] [&_textarea]:overflow-y-auto [&_textarea]:leading-6"
                id={fieldId}
                maxLength={30000}
                onChange={(event) => setText(event.target.value)}
                readOnly={pending}
                placeholder={"## 小标题\n\n- 要点"}
                value={text}
              />
            </div>
            <section aria-label="预览" className="flex min-h-0 min-w-0 flex-col gap-2">
              <span className="text-2xs text-tertiary">预览</span>
              {/* 编号写在正文左侧的留白里，滚动容器须给它让出位置。 */}
              <div className="-ml-3 min-h-0 flex-1 overflow-y-auto pl-3">
                {text.trim() ? <BoardProse md={text} /> : null}
              </div>
            </section>
          </div>
        </DialogPanel>
        {leaving ? (
          <DialogFooter>
            <p className="text-secondary text-xs max-sm:order-last sm:mr-auto" role="alert">
              这段文字还没有保存
            </p>
            <Button onClick={onDiscard} variant="tertiary">
              放弃修改
            </Button>
            <Button autoFocus onClick={onStay} variant="primary">
              继续编辑
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <DialogClose disabled={pending} render={<Button variant="tertiary" />}>
              取消
            </DialogClose>
            <Button disabled={!text.trim()} loading={pending} type="submit" variant="primary">
              保存
            </Button>
          </DialogFooter>
        )}
      </Form>
    </>
  );
}
