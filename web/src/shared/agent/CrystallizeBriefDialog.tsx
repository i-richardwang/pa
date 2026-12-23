import type { AgentTurnView, BoardPreset, BoardVisibility } from "@pa/server/console-protocol";
import { isSyntheticMetricId } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation, useSaveArtifactMutation, workspaceQueryOptions } from "#/queries";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  UPDATE_OPTIONS,
  VISIBILITY_OPTIONS,
} from "#/shared/Choice";
import {
  Alert,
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
import { type BriefPiece, briefSections, briefTiles, pieceView } from "./brief_board";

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

/** What becomes of a piece on the board, where that is not simply the card itself. */
function pieceNote(piece: BriefPiece): string | undefined {
  switch (piece.kind) {
    case "unavailable":
      return "无法放入看板";
    case "comparison":
    case "attribution":
      return "保留为文字摘要";
    case "prose":
      return "文字";
    case "card":
      return piece.payload.view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id))
        ? "同时存为我的指标"
        : undefined;
  }
}

const pieceName = (piece: BriefPiece): string =>
  piece.kind === "prose"
    ? excerpt(piece.markdown)
    : piece.kind === "unavailable"
      ? piece.reason
      : piece.payload.title;

function PieceRow({
  piece,
  chosen,
  onChoose,
}: {
  piece: BriefPiece;
  chosen: boolean;
  onChoose: (chosen: boolean) => void;
}): ReactElement {
  const available = piece.kind !== "unavailable";
  const note = pieceNote(piece);
  const id = useId();
  return (
    <li className="flex items-start gap-2.5 py-1.5" data-piece={piece.kind}>
      <Checkbox
        checked={available && chosen}
        className="mt-0.5"
        disabled={!available}
        id={id}
        onCheckedChange={(next) => onChoose(next === true)}
      />
      <label
        className={cn(
          "min-w-0 flex-1 text-xs leading-5",
          available ? "cursor-pointer" : "text-secondary",
          piece.kind === "prose" && "line-clamp-2 text-secondary",
        )}
        htmlFor={id}
      >
        {pieceName(piece)}
      </label>
      {note ? <span className="shrink-0 text-2xs text-tertiary leading-5">{note}</span> : null}
    </li>
  );
}

/** Turns the briefs of a conversation into a board of its own: cards as saved views, prose as text. */
export function CrystallizeBriefDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
  title: sessionTitle,
  turns,
  onOpenBoard,
  onDone,
}: {
  title: string;
  turns: readonly AgentTurnView[];
  onOpenBoard: (boardId: string) => void;
  onDone: () => void;
}): ReactElement {
  const field = useId();
  const workspace = useQuery(workspaceQueryOptions);
  const save = useSaveArtifactMutation();
  const create = useCreateBoardMutation();
  const sections = useMemo(() => briefSections(turns), [turns]);
  const [title, setTitle] = useState(sessionTitle);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<BoardVisibility>("private");
  const [preset, setPreset] = useState<BoardPreset>("dashboard");
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<string>();
  const [failure, setFailure] = useState<string>();
  /** Views saved so far, by what they were saved as: trying again after a failure reuses them. */
  const saved = useRef(new Map<string, string>());

  const chosen = sections
    .flatMap((section) => section.pieces)
    .filter((piece) => piece.kind !== "unavailable" && !left.has(piece.key));
  const busy = progress !== undefined;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !title.trim() || chosen.length === 0) return;
    setFailure(undefined);
    const viewKey = (key: string) => `${key}:${preset}:${visibility}`;
    const cards = chosen.flatMap((piece) => (piece.kind === "card" ? [piece] : []));
    let step = "";
    try {
      for (const [index, { key, payload }] of cards.entries()) {
        if (saved.current.has(viewKey(key))) continue;
        setProgress(`正在存视图 ${index + 1}/${cards.length}`);
        step = `存为视图「${payload.title}」失败：`;
        const view = await save.mutateAsync(pieceView(payload, { preset, visibility }));
        saved.current.set(viewKey(key), view.id);
      }
      setProgress("正在创建看板");
      step = "";
      const board = await create.mutateAsync({
        title: title.trim(),
        ...(description.trim() && { description: description.trim() }),
        preset,
        visibility,
        tiles: briefTiles(
          chosen,
          (key) => saved.current.get(viewKey(key))!,
          workspace.data?.publication_version,
        ),
      });
      toastManager.add({ type: "success", title: `已存为看板「${board.title}」` });
      onDone();
      onOpenBoard(board.id);
    } catch (error) {
      setFailure(`${step}${errorText(error) ?? "请稍后重试"}`);
      setProgress(undefined);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>存为看板</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void submit(event)}>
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
          {progress ? (
            <span aria-live="polite" className="mr-auto text-2xs text-secondary">
              {progress}
            </span>
          ) : null}
          <DialogClose render={<Button disabled={busy} variant="tertiary" />}>取消</DialogClose>
          <Button
            disabled={!title.trim() || chosen.length === 0}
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
