import { boardLayout, type BoardView } from "@pa/server/console-protocol";
import { type OrgScope, periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type ReactNode, useState } from "react";
import { orgDirectoryQueryOptions, sessionQueryOptions } from "#/queries";
import { TextIcon } from "lucide-react";
import { Button, Magpie, isComposingKey, useCommittedText } from "#/ui/index";
import { cn } from "#/lib/cn";
import { onlyOrgName, orgScopeSize } from "./board_model";

/** What a reader needs to know before trusting the numbers, on one line. */
function boardFacts(
  board: BoardView,
  watermark: string | null,
  latest: boolean,
  granted: string | null,
  editing: boolean,
): string {
  const facts: string[] = [];
  if (board.tiles.some((tile) => tile.kind === "artifact")) {
    if (latest) facts.push("正在预览最新数据，沿用原口径");
    else if (watermark && board.preset !== "report")
      facts.push(`可见数据最晚至 ${periodText(watermark)}`);
  }
  if (granted) facts.push(`只含${granted}`);
  if (!board.archived)
    facts.push(
      board.visibility === "shared"
        ? editing && board.owner === "self" && boardLayout(board) === "document"
          ? "团队共享，文字按原文展示"
          : "团队共享"
        : "仅自己可见",
    );
  return facts.join(" · ");
}

/**
 * The part of the organization this reader's grant leaves in every number; none when it leaves all
 * of it. Two readers of one board otherwise see different totals under the same title.
 */
function useGrantedPart(): string | null {
  const { data: session } = useQuery(sessionQueryOptions);
  const scope: OrgScope | null = session?.principal?.orgScope ?? null;
  const size = orgScopeSize(scope);
  const directory = useQuery({ ...orgDirectoryQueryOptions, enabled: size > 0 });
  if (size === 0) return null;
  return onlyOrgName(scope, directory.data?.departments) ?? `你有权限的 ${size} 个组织`;
}

type HeadingEditor = {
  titleRef: React.Ref<HTMLTextAreaElement>;
  title: string;
  description: string;
  onTitle: (value: string) => void;
  onDescription: (value: string) => void;
  onEnter: () => void;
};

/** A hidden copy sizes the field to its contents even on browsers without field-sizing. */
function HeadingField({
  editor,
  field,
  onFocus,
}: {
  editor: HeadingEditor;
  field: "title" | "description";
  onFocus?: () => void;
}) {
  const title = field === "title";
  const label = title ? "标题" : "说明";
  const input = useCommittedText<HTMLTextAreaElement>(
    editor[field],
    title ? (value) => editor.onTitle(value.replace(/[\r\n]+/g, " ")) : editor.onDescription,
  );
  return (
    <span
      className="relative block wrap-anywhere whitespace-pre-wrap after:invisible after:block after:content-[attr(data-replica)]"
      data-replica={`${input.value}\u200b`}
    >
      <Magpie.Textarea
        {...input}
        ref={title ? editor.titleRef : undefined}
        className="absolute inset-0 h-full w-full rounded-none border-0 bg-transparent p-0 [font:inherit] [color:inherit] [letter-spacing:inherit] focus:shadow-none"
        aria-label={label}
        placeholder={`添加${label}`}
        autoFocus={!title && !input.value}
        required={title}
        onFocus={onFocus}
        rows={1}
        maxLength={title ? 200 : 2000}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            isComposingKey(event.nativeEvent) ||
            (!title && event.shiftKey)
          )
            return;
          event.preventDefault();
          editor.onEnter();
        }}
      />
    </span>
  );
}

export function BoardMasthead({
  board,
  editor,
  heading,
  watermark,
  latest,
  children,
}: {
  board: BoardView;
  editor?: HeadingEditor;
  heading: React.Ref<HTMLHeadingElement>;
  watermark: string | null;
  /** Whether the views are shown on the latest data instead of what they were pinned to. */
  latest: boolean;
  /** The board's filters. */
  children?: ReactNode;
}): ReactElement {
  const granted = useGrantedPart();
  const [showField, setShowField] = useState(false);
  const description = editor ? editor.description : board.description;
  const showDescription = !!description || (editor && showField);
  return (
    <header className="flex flex-col gap-2 pt-4 pb-6 @3xl/board:pt-9 @3xl/board:pb-8">
      <h1
        ref={heading}
        className="whitespace-pre-wrap wrap-anywhere font-semibold text-2xl tracking-tight text-ink @sm/board:text-hero @3xl/board:text-[2rem] @3xl/board:leading-tight"
      >
        {editor ? <HeadingField field="title" editor={editor} /> : board.title}
      </h1>
      {showDescription ? (
        <p className="whitespace-pre-wrap wrap-anywhere text-body text-ink-soft">
          {editor ? (
            <HeadingField field="description" editor={editor} onFocus={() => setShowField(true)} />
          ) : (
            description
          )}
        </p>
      ) : null}
      <div
        className={cn(
          "relative flex min-w-0 items-center gap-2",
          boardLayout(board) === "document" &&
            board.owner === "self" &&
            !showDescription &&
            "@max-sm/board:pr-7",
        )}
      >
        {board.preset === "report" ? <Magpie.Tag>已定稿</Magpie.Tag> : null}
        {board.archived ? <Magpie.Tag>已归档</Magpie.Tag> : null}
        <p className="wrap-anywhere text-pretty text-caption text-secondary tabular-nums">
          {boardFacts(board, watermark, latest, granted, !!editor)}
        </p>
        {editor && !showDescription ? (
          <Button
            size="xs"
            variant="tertiary-subtle"
            aria-label="添加说明"
            title="添加说明"
            className="-my-1 shrink-0 @max-sm/board:absolute @max-sm/board:right-0 @max-sm/board:px-1"
            onClick={() => setShowField(true)}
          >
            <TextIcon aria-hidden="true" className="size-3.5 @sm/board:hidden" />
            <span className="@max-sm/board:hidden">添加说明</span>
          </Button>
        ) : null}
      </div>
      {children ? (
        <div className="mt-2 border-t border-line pt-1 empty:hidden">{children}</div>
      ) : null}
    </header>
  );
}
