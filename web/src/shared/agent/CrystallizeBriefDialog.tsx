import type { AgentTurnView, BoardPreset, BoardVisibility } from "@pa/server/console-protocol";
import { isSyntheticMetricId } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation, useSaveArtifactMutation, workspaceQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldLabel,
  Form,
  Input,
  RadioField,
  RadioGroup,
  Textarea,
  toastManager,
} from "#/ui/index";
import { type BriefPiece, briefSections, briefTiles, pieceView } from "./brief_board";

/** Characters of a paragraph shown to tell it from the others. */
const EXCERPT_CHARS = 90;
const excerpt = (markdown: string) => {
  const line = markdown
    .replace(/[#>*`|_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS)}…` : line;
};

/** What a piece that can only be told as text is called. */
const STATIC_PIECE = { comparison: "对比卡片", attribution: "归因拆解" } as const;

function PieceRow({
  piece,
  chosen,
  onChoose,
}: {
  piece: BriefPiece;
  chosen: boolean;
  onChoose: (chosen: boolean) => void;
}): ReactElement {
  const row = "flex items-start gap-2.5 rounded-lg border border-trans-10 px-3 py-2 text-xs";
  if (piece.kind === "unavailable")
    return (
      <li className={`${row} text-secondary`} data-piece={piece.kind}>
        <span className="min-w-0 flex-1">
          [{piece.evidence_id}] {piece.reason}
        </span>
        <Badge>不会放入看板</Badge>
      </li>
    );
  if (piece.kind === "comparison" || piece.kind === "attribution") {
    const name = STATIC_PIECE[piece.kind];
    return (
      <li className={`${row} flex-col`} data-piece={piece.kind}>
        <span className="flex w-full flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-primary">
            [{piece.evidence_id}] {piece.payload.title}
          </span>
          <Badge className="max-w-none" variant="warning">
            {name}（不可存为动态视图）
          </Badge>
        </span>
        <RadioGroup<"summary" | "skip">
          aria-label={`${name}的处理方式：${piece.payload.title}`}
          layout="wrap"
          onValueChange={(value) => onChoose(value === "summary")}
          value={chosen ? "summary" : "skip"}
        >
          <RadioField label="转为静态摘要瓦片" value="summary" />
          <RadioField label="跳过" value="skip" />
        </RadioGroup>
      </li>
    );
  }
  const name =
    piece.kind === "card"
      ? `[${piece.evidence_id}] ${piece.payload.title}`
      : excerpt(piece.markdown);
  const unnamed =
    piece.kind === "card" &&
    piece.payload.view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id));
  return (
    <li className={row} data-piece={piece.kind}>
      <Checkbox
        aria-label={name}
        checked={chosen}
        className="mt-0.5"
        onCheckedChange={(next) => onChoose(next === true)}
      />
      <span className="min-w-0 flex-1 text-primary leading-5">{name}</span>
      <Badge>{piece.kind === "prose" ? "叙述" : unnamed ? "视图 · 同时登记指标" : "视图"}</Badge>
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
        setProgress(`正在保存视图 ${index + 1}/${cards.length}`);
        step = `保存视图「${payload.title}」失败：`;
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
      toastManager.add({ type: "success", title: `已生成看板「${board.title}」` });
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
        <DialogTitle>结晶为看板</DialogTitle>
        <DialogDescription>
          卡片存为视图并放上新看板，叙述作为文本保留。原对话与其中的证据不受影响。
        </DialogDescription>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void submit(event)}>
        <DialogPanel className="grid gap-4">
          {failure ? (
            <Alert variant="error">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${field}-title`}>看板名称</FieldLabel>
            <Input
              id={`${field}-title`}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${field}-description`}>看板简介（可选）</FieldLabel>
            <Textarea
              id={`${field}-description`}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Field>
          <RadioGroup<BoardPreset>
            aria-label="看板类型"
            layout="wrap"
            onValueChange={setPreset}
            value={preset}
          >
            <RadioField label="动态追踪看板（随最新数据更新）" value="dashboard" />
            <RadioField label="定格汇报报告（锁定口径与数据）" value="report" />
          </RadioGroup>
          <RadioGroup<BoardVisibility>
            aria-label="可见范围"
            layout="wrap"
            onValueChange={setVisibility}
            value={visibility}
          >
            <RadioField label="仅自己" value="private" />
            <RadioField label="团队共享" value="shared" />
          </RadioGroup>
          {sections.map(({ turnId, question, pieces }) => (
            <section aria-label={question} className="flex flex-col gap-1.5" key={turnId}>
              <h3 className="truncate text-2xs text-secondary" title={question}>
                {question}
              </h3>
              <ul className="flex flex-col gap-1.5">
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
            生成看板（{chosen.length} 项）
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
