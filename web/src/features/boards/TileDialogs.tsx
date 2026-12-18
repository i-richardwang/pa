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

import { artifactBlockReason, isArtifactFullyLocked } from "./board_model";

/** Picks a saved card for a new tile; shared boards require shared cards, report boards require fully locked cards. */
export function AddArtifactDialog({
  open,
  onOpenChange,
  sharedBoard,
  reportBoard,
  pending,
  error,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sharedBoard: boolean;
  reportBoard: boolean;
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

  const description =
    reportBoard && sharedBoard
      ? "共享的定稿汇报仅允许添加团队共享的「定格快照」视图（逻辑、数据版本与观察时点均锁定）。"
      : reportBoard
        ? "定稿汇报仅允许添加「定格快照」视图（逻辑、数据版本与观察时点均锁定）。"
        : sharedBoard
          ? "团队共享看板只能放入团队共享的视图。"
          : "从已存视图中选择一张放入看板。";

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加视图</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-3">
          {error || loadError ? (
            <Alert variant="error">
              <AlertTitle>{error ?? loadError}</AlertTitle>
            </Alert>
          ) : null}
          <Input
            aria-label="搜索已存视图"
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索已存视图"
            size="sm"
            type="search"
            value={keyword}
          />
          <ScrollArea className="max-h-80 rounded-md border border-trans-10" scrollFade>
            <div className="flex flex-col gap-0.5 p-1">
              {artifacts.isPending ? <LoadingMark className="py-10" /> : null}
              {artifacts.data && visible.length === 0 ? (
                <EmptyPanel text="没有可放入的已存视图，先在探索页存一张视图" />
              ) : null}
              {visible.map((artifact) => {
                const locked = isArtifactFullyLocked(artifact);
                const blockReason = artifactBlockReason(artifact, { sharedBoard, reportBoard });
                return (
                  <button
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={Boolean(blockReason) || pending}
                    key={artifact.id}
                    onClick={() => onPick(artifact)}
                    title={blockReason ?? undefined}
                    type="button"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-primary text-xs">{artifact.title}</span>
                      {blockReason ? (
                        <span className="truncate text-secondary text-2xs">{blockReason}</span>
                      ) : null}
                    </div>
                    <Badge variant={locked ? "success" : "neutral"}>
                      {locked ? "定格快照" : "动态追踪"}
                    </Badge>
                    <Badge>{artifact.visibility === "shared" ? "团队共享" : "仅自己"}</Badge>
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
        <DialogTitle>{initialText ? "编辑文本说明" : "添加文本说明"}</DialogTitle>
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
