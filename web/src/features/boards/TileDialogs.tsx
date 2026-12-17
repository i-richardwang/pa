import type { ArtifactView } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { artifactsQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldLabel,
  Form,
  Input,
  ScrollArea,
  Textarea,
} from "#/ui/index";

/** Picks a saved card for a new tile; a shared board only takes shared cards. */
export function AddArtifactDialog({
  open,
  onOpenChange,
  sharedBoard,
  pending,
  error,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sharedBoard: boolean;
  pending: boolean;
  error: string | null;
  onPick: (artifact: ArtifactView) => void;
}): ReactElement {
  const artifacts = useQuery({ ...artifactsQueryOptions, enabled: open });
  const [keyword, setKeyword] = useState("");
  const loadError = errorText(artifacts.error);
  const visible = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return (artifacts.data ?? []).filter(
      (artifact) =>
        !artifact.archived && (!needle || artifact.title.toLowerCase().includes(needle)),
    );
  }, [artifacts.data, keyword]);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加卡片</DialogTitle>
          <DialogDescription>
            {sharedBoard ? "共享画布只能放入团队共享的卡片。" : "从已存卡片中选择一张放入画布。"}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-3">
          {error || loadError ? (
            <Alert variant="error">
              <AlertTitle>{error ?? loadError}</AlertTitle>
            </Alert>
          ) : null}
          <Input
            aria-label="搜索已存卡片"
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索已存卡片"
            size="sm"
            type="search"
            value={keyword}
          />
          <ScrollArea className="max-h-80 rounded-md border border-trans-10" scrollFade>
            <div className="flex flex-col gap-0.5 p-1">
              {artifacts.isPending ? <LoadingMark className="py-10" /> : null}
              {artifacts.data && visible.length === 0 ? (
                <EmptyPanel text="没有可放入的已存卡片，先在工作台存一张卡片" />
              ) : null}
              {visible.map((artifact) => {
                const blocked = sharedBoard && artifact.visibility === "private";
                return (
                  <button
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={blocked || pending}
                    key={artifact.id}
                    onClick={() => onPick(artifact)}
                    title={blocked ? "私有卡片不能放入共享画布" : undefined}
                    type="button"
                  >
                    <span className="min-w-0 flex-1 truncate text-primary text-xs">
                      {artifact.title}
                    </span>
                    <Badge>{artifact.visibility === "shared" ? "共享" : "私有"}</Badge>
                  </button>
                );
              })}
            </div>
          </ScrollArea>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>关闭</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function MarkdownTileDialog({
  open,
  onOpenChange,
  initialText,
  pending,
  error,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialText: string;
  pending: boolean;
  error: string | null;
  onSubmit: (text: string) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        {open ? (
          <MarkdownForm
            error={error}
            initialText={initialText}
            onSubmit={onSubmit}
            pending={pending}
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
  onSubmit,
}: {
  initialText: string;
  pending: boolean;
  error: string | null;
  onSubmit: (text: string) => void;
}): ReactElement {
  const fieldId = useId();
  const [text, setText] = useState(initialText);

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (text.trim() && !pending) onSubmit(text.trim());
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initialText ? "编辑文本瓦片" : "添加文本瓦片"}</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={handleSubmit}>
        <DialogPanel className="grid gap-3">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${fieldId}-text`}>内容（支持 Markdown）</FieldLabel>
            <Textarea
              id={`${fieldId}-text`}
              maxLength={30000}
              onChange={(event) => setText(event.target.value)}
              rows={8}
              value={text}
            />
          </Field>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button disabled={!text.trim()} loading={pending} type="submit" variant="primary">
            保存
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
