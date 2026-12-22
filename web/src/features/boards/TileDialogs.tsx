import type { BoardView, WorkspaceUnit } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  usePinRunMutation,
  useRunQueryMutation,
} from "#/queries";
import { boardPin, filterArtifacts } from "#/shared/saved_view";
import { filterMetrics, filterOfficialViews, groupByDomain } from "#/shared/catalog";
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
  TextMarkdown,
} from "#/ui/index";
import { artifactBlockReason, isArtifactFullyLocked } from "./board_model";

type PickerTab = "views" | "metrics" | "personal" | "saved";
type RunQueryInput = Parameters<ReturnType<typeof useRunQueryMutation>["mutateAsync"]>[0];

const SEARCH_PLACEHOLDER: Record<PickerTab, string> = {
  views: "搜索官方视图",
  metrics: "搜索官方指标或业务域",
  personal: "搜索我的指标",
  saved: "搜索已存视图",
};

/**
 * Adds a view to a board directly: pick an official view, an official metric or one of the
 * caller's own metrics (run, saved with pins and visibility matching the board, and sized to
 * its result), or an existing saved view.
 */
export function AddArtifactDialog({
  board,
  open,
  onOpenChange,
  pending,
  error,
  onAdd,
  onPinned,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  error: string | null;
  /** Adds a view that is already saved. */
  onAdd: (artifactId: string) => void;
  /** The board after a new view was saved and shown on it. */
  onPinned: (board: BoardView) => void;
}): ReactElement {
  const sharedBoard = board.visibility === "shared";
  const reportBoard = board.preset === "report";
  const [tab, setTab] = useState<PickerTab>("views");
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const views = useQuery({ ...officialViewsQueryOptions, enabled: open });
  const units = useQuery({ ...certifiedUnitsQueryOptions, enabled: open });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: open });
  const artifacts = useQuery({ ...artifactsQueryOptions, enabled: open });

  const query = useRunQueryMutation();
  const pin = usePinRunMutation();

  const loadError =
    errorText(views.error) ??
    errorText(units.error) ??
    errorText(personal.error) ??
    errorText(artifacts.error);
  const busy = pending || busyId !== null;

  const visibleViews = useMemo(
    () => filterOfficialViews(views.data ?? [], keyword),
    [views.data, keyword],
  );
  const metricGroups = useMemo(() => {
    const list: readonly WorkspaceUnit[] = (tab === "personal" ? personal.data : units.data) ?? [];
    return groupByDomain(filterMetrics(list, keyword));
  }, [tab, units.data, personal.data, keyword]);
  const visibleArtifacts = useMemo(
    () => filterArtifacts(artifacts.data ?? [], keyword),
    [artifacts.data, keyword],
  );

  /** Runs the pick, then saves its card as a view matching the board and shows it there. */
  async function pick(key: string, title: string, launch: RunQueryInput): Promise<void> {
    if (busy) return;
    setBusyId(key);
    setActionError(null);
    try {
      const payload = await query.mutateAsync(launch);
      const intent = reportBoard ? "snapshot" : "live";
      const updated = await pin.mutateAsync({
        ...boardPin(payload, { title, visibility: board.visibility, intent }),
        board: { kind: "existing", id: board.id, revision: board.revision },
      });
      onPinned(updated);
    } catch (reason) {
      setActionError(errorText(reason) ?? `添加「${title}」失败`);
    } finally {
      setBusyId(null);
    }
  }

  const description = reportBoard
    ? "可直接选择官方视图、官方指标或我的指标（将自动以「定格快照」锁定加入），或从已有的定格快照视图中选择。"
    : sharedBoard
      ? "可直接选择官方视图、官方指标或我的指标（将自动设为团队共享并随月更新），或选择团队共享的已存视图。"
      : "可直接选择官方视图、官方指标或我的指标一键上板，或从已存视图中添加。";

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加视图</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-3">
          {error || actionError || loadError ? (
            <Alert variant="error">
              <AlertTitle>{error ?? actionError ?? loadError}</AlertTitle>
            </Alert>
          ) : null}

          <div
            aria-label="视图来源分类"
            className="grid grid-cols-4 gap-1 rounded-lg bg-surface-secondary p-0.5 text-xs"
            role="tablist"
          >
            {(
              [
                { id: "views", label: "官方视图", count: views.data?.length },
                { id: "metrics", label: "官方指标", count: units.data?.length },
                { id: "personal", label: "我的指标", count: personal.data?.length },
                { id: "saved", label: "已存视图", count: visibleArtifacts.length },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  aria-selected={active}
                  className={`cursor-pointer rounded-md px-2 py-1 text-center transition-colors pa-focus ${
                    active
                      ? "bg-surface-primary font-book text-primary"
                      : "text-secondary hover:text-primary"
                  }`}
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  role="tab"
                  type="button"
                >
                  {item.label}
                  {item.count !== undefined ? (
                    <span className="ml-1 text-2xs text-tertiary tabular-nums">{item.count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <Input
            aria-label="搜索视图或指标"
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={SEARCH_PLACEHOLDER[tab]}
            size="sm"
            type="search"
            value={keyword}
          />

          <ScrollArea className="max-h-80 rounded-md border border-trans-10" scrollFade>
            <div className="flex flex-col gap-0.5 p-1">
              {tab === "views" ? (
                <>
                  {views.isPending ? <LoadingMark className="py-10" /> : null}
                  {views.data && visibleViews.length === 0 ? (
                    <EmptyPanel text={keyword ? "没有匹配的官方视图" : "暂无官方视图"} />
                  ) : null}
                  {visibleViews.map((view) => (
                    <button
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50 pa-focus"
                      disabled={busy}
                      key={view.id}
                      onClick={() => void pick(`view:${view.id}`, view.title, { from: view.id })}
                      type="button"
                    >
                      <LayoutGridIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-secondary"
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-book text-primary text-xs">
                          {view.title}
                        </span>
                        {view.description ? (
                          <span className="truncate text-2xs text-secondary">
                            {view.description}
                          </span>
                        ) : null}
                      </div>
                      {view.domain ? <Badge>{view.domain}</Badge> : null}
                      {busyId === `view:${view.id}` ? (
                        <LoadingMark className="size-3.5" />
                      ) : (
                        <PlusIcon aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
                      )}
                    </button>
                  ))}
                </>
              ) : tab !== "saved" ? (
                <>
                  {(tab === "personal" ? personal : units).isPending ? (
                    <LoadingMark className="py-10" />
                  ) : metricGroups.length === 0 ? (
                    <EmptyPanel
                      text={
                        keyword
                          ? "没有匹配的指标"
                          : tab === "personal"
                            ? "还没有个人指标，可在探索中基于官方指标派生"
                            : "暂无官方指标"
                      }
                    />
                  ) : null}
                  {metricGroups.map((group) => (
                    <div className="flex flex-col gap-0.5" key={group.domain}>
                      <div className="px-2.5 pt-2 pb-0.5 font-book text-2xs text-tertiary">
                        {group.domain}
                      </div>
                      {group.items.map((unit) => (
                        <button
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50 pa-focus"
                          disabled={busy}
                          key={unit.id}
                          onClick={() =>
                            void pick(`unit:${unit.id}`, unit.title, { metrics: [unit.id] })
                          }
                          type="button"
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate font-book text-primary text-xs">
                              {unit.title}
                            </span>
                            {unit.description ? (
                              <span className="truncate text-2xs text-secondary">
                                {unit.description}
                              </span>
                            ) : null}
                          </div>
                          {busyId === `unit:${unit.id}` ? (
                            <LoadingMark className="size-3.5" />
                          ) : (
                            <PlusIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-secondary"
                            />
                          )}
                        </button>
                      ))}
                    </div>
                  ))}
                </>
              ) : (
                <>
                  {artifacts.isPending ? <LoadingMark className="py-10" /> : null}
                  {artifacts.data && visibleArtifacts.length === 0 ? (
                    <EmptyPanel text="没有可放入的已存视图，可切到「官方视图」或「官方指标」直接添加" />
                  ) : null}
                  {visibleArtifacts.map((artifact) => {
                    const locked = isArtifactFullyLocked(artifact);
                    const blockReason = artifactBlockReason(artifact, { sharedBoard, reportBoard });
                    return (
                      <button
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50 pa-focus"
                        disabled={Boolean(blockReason) || busy}
                        key={artifact.id}
                        onClick={() => onAdd(artifact.id)}
                        title={blockReason ?? undefined}
                        type="button"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-primary text-xs">{artifact.title}</span>
                          {blockReason ? (
                            <span className="truncate text-2xs text-secondary">{blockReason}</span>
                          ) : null}
                        </div>
                        <Badge variant={locked ? "success" : "neutral"}>
                          {locked ? "定格快照" : "动态追踪"}
                        </Badge>
                        <Badge>{artifact.visibility === "shared" ? "团队共享" : "仅自己"}</Badge>
                      </button>
                    );
                  })}
                </>
              )}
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
      <DialogPopup className="sm:max-w-3xl">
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
          <div className="grid gap-4 sm:grid-cols-2">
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
            <div className="min-w-0 rounded-xl bg-surface-secondary p-3 text-xs">
              <p className="mb-2 text-tertiary">实时预览 · 以 # 或 &gt; 加空格开头可无框显示</p>
              <TextMarkdown md={text} />
            </div>
          </div>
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
