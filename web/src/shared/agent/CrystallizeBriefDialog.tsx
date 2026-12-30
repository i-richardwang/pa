import { clockSummary, isAttribution } from "@pa/kernel/protocol";
import { tableColumns } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import type {
  AgentTurnView,
  TurnCard,
  BoardLayout,
  BoardPreset,
  BoardVisibility,
  BoardView,
} from "@pa/server/console-protocol";
import {
  type FormEvent,
  type ReactElement,
  useId,
  useMemo,
  useState,
  useLayoutEffect,
  useRef,
} from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { shownCardQueryOptions, useCrystallizeBriefMutation } from "#/queries";
import { BoardLayoutChoice, UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  Checkbox,
  DialogClose,
  Input,
  Textarea,
  TextMarkdown,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
} from "#/ui/index";
import { type BriefPiece, briefSections, completeAnswers } from "./brief_board";

type OpenBrief = (board: BoardView, turnIds: ReadonlySet<number>) => void;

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

/** Reuse the displayed card without fetching another result just to label a choice. */
function CardContext({ card, position }: { card: TurnCard; position: number }) {
  const { data, isError } = useQuery({ ...shownCardQueryOptions(card.run_id), enabled: false });
  const payload = !isError && data?.payload;
  if (!payload || isAttribution(payload))
    return (
      <>
        {card.records && "仅保存汇总 · "}第 {position} 张 · {card.row_count}{" "}
        {card.base_run_id ? "个维度" : "行"}
      </>
    );
  const groups = tableColumns(payload)
    .filter(({ column, code }) => column.role === "dimension" && !code)
    .map(({ column }) => column.title);
  return (
    <>
      {[
        `第 ${position} 张`,
        card.records && "仅保存汇总",
        clockSummary(payload.clock, payload.meta.clock_points),
        groups.length ? `按${groups.join("、")}` : undefined,
      ]
        .filter(Boolean)
        .join(" · ")}
    </>
  );
}

function PieceRow({
  piece,
  distinction,
  chosen,
  onChoose,
}: {
  piece: BriefPiece;
  distinction?: ReactElement;
  chosen: boolean;
  onChoose: (chosen: boolean) => void;
}): ReactElement {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const preview = useRef<HTMLLabelElement>(null);
  const [clipped, setClipped] = useState(false);
  const text = piece.kind === "prose" ? excerpt(piece.markdown) : piece.card.title;
  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || expanded || piece.kind !== "prose") return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [piece, expanded]);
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
          ref={preview}
          className={cn(
            "block wrap-anywhere text-xs leading-5",
            piece.item ? "cursor-pointer" : "text-tertiary",
            piece.kind === "prose" && "line-clamp-2 text-secondary",
            expanded && "sr-only",
          )}
          htmlFor={id}
        >
          {expanded ? "选择这段正文" : text}
          {distinction && <span className="ml-2 text-secondary">{distinction}</span>}
        </label>
        {piece.kind === "prose" && (
          <>
            {expanded && (
              <TextMarkdown className="text-xs leading-5 wrap-anywhere" md={piece.markdown} />
            )}
            {(expanded || clipped || text !== piece.markdown.trim()) && (
              <Button
                aria-expanded={expanded}
                size="xs"
                variant="tertiary"
                type="button"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "收起正文" : "展开查看完整正文"}
              </Button>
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
  onClose,
  ...form
}: {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  title: string;
  turns: readonly AgentTurnView[];
  onOpenBoard: OpenBrief;
}): ReactElement {
  const crystallize = useCrystallizeBriefMutation();
  const { reset } = crystallize;
  useLayoutEffect(() => {
    if (open) reset();
  }, [open, reset]);
  return (
    <Dialog
      title="整理为看板或报告"
      size="lg"
      open={open}
      onOpenChange={(next) => !next && onClose()}
      busy={crystallize.isPending}
    >
      <CrystallizeBriefForm {...form} onDone={onClose} crystallize={crystallize} />
    </Dialog>
  );
}

function CrystallizeBriefForm({
  sessionId,
  title: sessionTitle,
  turns,
  onOpenBoard,
  onDone,
  crystallize,
}: {
  sessionId: string;
  title: string;
  turns: readonly AgentTurnView[];
  onOpenBoard: OpenBrief;
  onDone: () => void;
  crystallize: ReturnType<typeof useCrystallizeBriefMutation>;
}): ReactElement {
  const [title, setTitle] = useState(sessionTitle);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<BoardVisibility>("private");
  const [layout, setLayout] = useState<BoardLayout>("grid");
  const sections = useMemo(() => briefSections(turns, layout), [turns, layout]);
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
          onDone();
          onOpenBoard(board, completeAnswers(turns, items));
        },
      },
    );
  }

  return (
    <DialogForm onSubmit={submit}>
      <DialogBody>
        <div className="grid gap-4">
          {failure ? <Alert tone="danger" title={failure} role="alert" /> : null}
          <Field label="名称">
            <Input
              maxLength={200}
              pattern=".*\S.*"
              title={layout === "document" ? "请输入报告名称" : "请输入看板名称"}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Field>
          <Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Field>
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
            <Alert
              tone="warning"
              role="alert"
              title="选中的正文会按原文向所有查看者展示，不会按查看者的组织或数据权限裁剪。请确认不含越权数据。"
            />
          ) : null}
          <div className="flex flex-col gap-2">
            <h3 className="text-secondary text-xs">
              {layout === "document" ? "放入报告的内容" : "放入看板的内容"}
            </h3>
            {items.length === 0 && (
              <p className="text-xs text-secondary" role="status">
                {sections.some((section) => section.pieces.some((piece) => piece.item))
                  ? "请至少选择一项内容"
                  : "这段对话暂无可保存的内容"}
              </p>
            )}
            {sections.map(({ turnId, question, pieces }) => (
              <section aria-label={question} key={turnId}>
                {sections.length > 1 ? (
                  <h4 className="truncate pt-1 font-medium text-xs leading-6" title={question}>
                    {question}
                  </h4>
                ) : null}
                <ul>
                  {pieces.map((piece, index) => (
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
                      distinction={
                        piece.kind === "card" &&
                        pieces.some(
                          (other) =>
                            other !== piece &&
                            other.kind === "card" &&
                            other.card.title === piece.card.title,
                        ) ? (
                          <CardContext card={piece.card} position={index + 1} />
                        ) : undefined
                      }
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose disabled={busy} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button unavailable={items.length === 0} loading={busy} type="submit" variant="primary">
          {layout === "document" ? "存为报告" : "存为看板"}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
