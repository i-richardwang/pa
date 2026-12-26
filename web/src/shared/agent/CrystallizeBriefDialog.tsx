import type { AgentTurnView, BoardPreset, BoardVisibility } from "@pa/server/console-protocol";
import { type CardPayload, isAttribution, isSyntheticMetricId } from "@pa/kernel/protocol";
import { useQueries, useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { shownCardQueryOptions, useCrystallizeBriefMutation } from "#/queries";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  UPDATE_OPTIONS,
  VISIBILITY_OPTIONS,
} from "#/shared/Choice";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldLabel,
  Form,
  Input,
  Textarea,
  toastManager,
} from "#/ui/index";
import { type BriefPiece, briefSections } from "./brief_board";

const [LIVE, SNAPSHOT] = UPDATE_OPTIONS;
/** A board keeps up with its data or stays as it is, and its kind follows from that. */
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

/** A saved view replays one side only, and an attribution is no view: a board can only tell them. */
const keptAsView = (payload: CardPayload) =>
  isAttribution(payload) || payload.comparison ? undefined : payload;

/** What becomes of a card on the board, where that is not simply the card itself. */
function CardNote({ runId }: { runId: string }): ReactElement | null {
  const { data, error } = useQuery(shownCardQueryOptions(runId));
  if (error || !data) return null;
  const view = keptAsView(data.payload);
  if (!view) return <PieceNote>保留为文字摘要</PieceNote>;
  return view.view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id)) ? (
    <PieceNote>同时存为我的指标</PieceNote>
  ) : null;
}

const PieceNote = ({ children }: { children: string }): ReactElement => (
  <span className="shrink-0 text-2xs text-tertiary leading-5">{children}</span>
);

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
  return (
    <li className="flex items-start gap-2.5 py-1.5" data-piece={piece.kind}>
      <Checkbox
        checked={chosen}
        className="mt-0.5"
        id={id}
        onCheckedChange={(next) => onChoose(next === true)}
      />
      <label
        className={cn(
          "min-w-0 flex-1 cursor-pointer text-xs leading-5",
          piece.kind === "prose" && "line-clamp-2 text-secondary",
        )}
        htmlFor={id}
      >
        {piece.kind === "prose" ? excerpt(piece.markdown) : piece.card.title}
      </label>
      {piece.kind === "prose" ? (
        <PieceNote>文字</PieceNote>
      ) : (
        <CardNote runId={piece.card.run_id} />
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-2xl">
        {open ? <CrystallizeBriefForm {...form} onDone={() => onOpenChange(false)} /> : null}
      </DialogPopup>
    </Dialog>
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
  const field = useId();
  const crystallize = useCrystallizeBriefMutation();
  const sections = useMemo(() => briefSections(turns), [turns]);
  const [title, setTitle] = useState(sessionTitle);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<BoardVisibility>("private");
  const [preset, setPreset] = useState<BoardPreset>("dashboard");
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const busy = crystallize.isPending;
  const failure = crystallize.error && (errorText(crystallize.error) ?? "请稍后重试");

  const chosen = sections
    .flatMap((section) => section.pieces)
    .filter((piece) => !left.has(piece.key));
  const items = chosen.map((piece) => piece.item);
  // A card not read yet may turn out to be text, so it counts until it proves to be a view.
  const cardAsText = useQueries({
    queries: chosen.flatMap((piece) =>
      piece.kind === "card" ? [shownCardQueryOptions(piece.card.run_id)] : [],
    ),
    combine: (cards) =>
      cards.some(({ data, error }) => !!error || !data || !keptAsView(data.payload)),
  });
  const sharesText =
    visibility === "shared" && (cardAsText || chosen.some((piece) => piece.kind === "prose"));

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (busy || !title.trim() || items.length === 0) return;
    crystallize.mutate(
      {
        session_id: sessionId,
        title: title.trim(),
        ...(description.trim() && { description: description.trim() }),
        preset,
        visibility,
        items,
      },
      {
        onSuccess: (board) => {
          toastManager.add({ type: "success", title: `已存为看板「${board.title}」` });
          onDone();
          onOpenBoard(board.id);
        },
      },
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>存为看板</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={submit}>
        <DialogPanel className="grid gap-4">
          {failure ? (
            <Alert variant="error">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${field}-title`}>名称</FieldLabel>
            <Input
              id={`${field}-title`}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${field}-description`}>说明（可选）</FieldLabel>
            <Textarea
              className="[&_textarea]:min-h-10"
              id={`${field}-description`}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Field>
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
                团队共享看板中的文字内容（含对话结论与对比/归因文字摘要）会按原文向所有查看者展示，不会按查看者的组织或数据权限重新裁剪，请确认不含越权数据。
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
                      chosen={!left.has(piece.key)}
                      key={piece.key}
                      onChoose={(keep) =>
                        setLeft((current) => {
                          const next = new Set(current);
                          if (keep) next.delete(piece.key);
                          else next.add(piece.key);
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
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button disabled={busy} variant="tertiary" />}>取消</DialogClose>
          <Button
            disabled={!title.trim() || items.length === 0}
            loading={busy}
            type="submit"
            variant="primary"
          >
            存为看板
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
