import type {
  AgentTurnView,
  BoardLayout,
  BoardPreset,
  BoardVisibility,
} from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useCrystallizeBriefMutation } from "#/queries";
import { BoardLayoutChoice, UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  Magpie,
  Alert,
  AlertDescription,
  AlertTitle,
  Checkbox,
  DialogClose,
  Input,
  Textarea,
  toastManager,
} from "#/ui/index";
import { type BriefPiece, briefSections } from "./brief_board";

const [LIVE, SNAPSHOT] = UPDATE_OPTIONS;
/** Independent of layout, a saved conversation may lock its data immediately. */
const PRESET_OPTIONS: readonly ChoiceOption<BoardPreset>[] = [
  { ...LIVE, value: "dashboard" },
  { ...SNAPSHOT, value: "report" },
];

/** Characters of a paragraph shown to tell it from the others. */
const EXCERPT_CHARS = 90;
const excerpt = (markdown: string) => {
  const line = markdown
    .replace(/^[\s>#*+|-]+/gm, " ")
    .replace(/[*`|_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS)}…` : line;
};

function PieceRow({
  piece,
  chosen,
  onChoose,
}: {
  piece: BriefPiece;
  chosen: boolean;
  onChoose: (chosen: boolean) => void;
}): ReactElement {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <li className="flex items-start gap-2.5 py-1.5" data-piece={piece.kind}>
      <Checkbox
        checked={chosen}
        disabled={!piece.item}
        className="mt-0.5"
        id={id}
        onCheckedChange={(next) => onChoose(next === true)}
      />
      <div className="min-w-0 flex-1">
        <label
          className={cn(
            "block wrap-anywhere text-xs leading-5",
            piece.item ? "cursor-pointer" : "text-tertiary",
            piece.kind === "prose" && "line-clamp-2 text-secondary",
          )}
          htmlFor={id}
        >
          {piece.kind === "prose" ? excerpt(piece.markdown) : piece.card.title}
        </label>
        {piece.kind === "prose" && (
          <>
            <Magpie.Button
              aria-expanded={expanded}
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "收起正文" : "展开查看完整正文"}
            </Magpie.Button>
            {expanded && (
              <p className="wrap-anywhere whitespace-pre-wrap text-xs leading-5">
                {piece.markdown}
              </p>
            )}
          </>
        )}
      </div>
      {!piece.item && (
        <span className="shrink-0 text-2xs text-secondary leading-5">不支持存为视图</span>
      )}
    </li>
  );
}

/** Turns the answers of a conversation into a board of its own: cards as saved views, prose as text. */
export function CrystallizeBriefDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  title: string;
  turns: readonly AgentTurnView[];
  onOpenBoard: (boardId: string) => void;
}): ReactElement {
  return (
    <Magpie.Dialog title="存为看板" size="lg" onOpenChange={onOpenChange} open={open}>
      {open ? <CrystallizeBriefForm {...form} onDone={() => onOpenChange(false)} /> : null}
    </Magpie.Dialog>
  );
}

function CrystallizeBriefForm({
  sessionId,
  title: sessionTitle,
  turns,
  onOpenBoard,
  onDone,
}: {
  sessionId: string;
  title: string;
  turns: readonly AgentTurnView[];
  onOpenBoard: (boardId: string) => void;
  onDone: () => void;
}): ReactElement {
  const crystallize = useCrystallizeBriefMutation();
  const sections = useMemo(() => briefSections(turns), [turns]);
  const [title, setTitle] = useState(sessionTitle);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<BoardVisibility>("private");
  const [layout, setLayout] = useState<BoardLayout>("grid");
  const [preset, setPreset] = useState<BoardPreset>("dashboard");
  const [selected, setSelected] = useState(
    () =>
      new Set(
        sections.flatMap(({ pieces }) =>
          pieces.filter((piece) => piece.kind === "card" && piece.item).map(({ key }) => key),
        ),
      ),
  );
  const busy = crystallize.isPending;
  const failure = crystallize.error && (errorText(crystallize.error) ?? "请稍后重试");

  const items = sections.flatMap(({ pieces }) =>
    pieces.flatMap(({ key, item }) => (item && selected.has(key) ? [item] : [])),
  );
  const sharesText = visibility === "shared" && items.some((item) => item.kind === "prose");

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (busy || !title.trim() || items.length === 0) return;
    crystallize.mutate(
      {
        session_id: sessionId,
        title: title.trim(),
        ...(description.trim() && { description: description.trim() }),
        preset,
        layout_mode: layout,
        visibility,
        items,
      },
      {
        onSuccess: (board) => {
          toastManager.add({
            type: "success",
            title: `已存为${layout === "document" ? "报告" : "看板"}「${board.title}」`,
          });
          onDone();
          onOpenBoard(board.id);
        },
      },
    );
  }

  return (
    <Magpie.DialogForm onSubmit={submit}>
      <Magpie.DialogBody>
        <div className="grid gap-4">
          {failure ? (
            <Alert variant="error">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          ) : null}
          <Magpie.Field label="名称">
            <Input
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Magpie.Field>
          <Magpie.Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Magpie.Field>
          <BoardLayoutChoice value={layout} onChange={setLayout} />
          <ChoiceCards
            label="更新方式"
            onChange={setPreset}
            options={PRESET_OPTIONS}
            value={preset}
          />
          <ChoiceLine
            label="谁能看"
            onChange={setVisibility}
            options={VISIBILITY_OPTIONS}
            value={visibility}
          />
          {sharesText ? (
            <Alert variant="warning">
              <AlertDescription>
                选中的正文会按原文向所有查看者展示，不会按查看者的组织或数据权限裁剪。请确认不含越权数据。
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-col gap-2">
            <h3 className="text-secondary text-xs">放入看板的内容</h3>
            {sections.map(({ turnId, question, pieces }) => (
              <section aria-label={question} key={turnId}>
                {sections.length > 1 ? (
                  <h4 className="truncate pt-1 font-medium text-xs leading-6" title={question}>
                    {question}
                  </h4>
                ) : null}
                <ul>
                  {pieces.map((piece) => (
                    <PieceRow
                      chosen={!!piece.item && selected.has(piece.key)}
                      key={piece.key}
                      onChoose={(keep) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (keep) next.add(piece.key);
                          else next.delete(piece.key);
                          return next;
                        })
                      }
                      piece={piece}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose render={<Magpie.Button disabled={busy} variant="ghost" />}>取消</DialogClose>
        <Magpie.Button
          disabled={!title.trim() || items.length === 0}
          loading={busy}
          type="submit"
          variant="primary"
        >
          存为看板
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}
