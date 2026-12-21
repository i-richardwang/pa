import type { CertifiedUnitView, OfficialViewSummary } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import {
  applySaveIntent,
  defaultPinForm,
  filterOfficialViews,
  groupUnitsByDomain,
  saveArtifactInput,
  suggestTileSize,
} from "#/features/studio/studio_model";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  useRunQueryMutation,
  useSaveArtifactMutation,
} from "#/queries";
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

type PickerTab = "views" | "metrics" | "saved";

/**
 * Adds a view to a board directly: pick an Official View, an Official Metric (auto-run, saved
 * with board-matched pins & visibility, and auto-sized), or an existing Saved View.
 */
export function AddArtifactDialog({
  open,
  onOpenChange,
  sharedBoard,
  reportBoard,
  pending,
  error,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sharedBoard: boolean;
  reportBoard: boolean;
  pending: boolean;
  error: string | null;
  onAdd: (picked: { artifactId: string; size?: { w: number; h: number } }) => void;
}): ReactElement {
  const [tab, setTab] = useState<PickerTab>("views");
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const views = useQuery({ ...officialViewsQueryOptions, enabled: open });
  const units = useQuery({ ...certifiedUnitsQueryOptions, enabled: open });
  const artifacts = useQuery({ ...artifactsQueryOptions, enabled: open });

  const query = useRunQueryMutation();
  const saveArtifact = useSaveArtifactMutation();

  const loadError = errorText(views.error) ?? errorText(units.error) ?? errorText(artifacts.error);
  const busy = pending || busyId !== null;

  const visibleViews = useMemo(
    () => filterOfficialViews(views.data ?? [], keyword),
    [views.data, keyword],
  );
  const groupedUnits = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    const list = (units.data ?? []).filter(
      (u) =>
        !needle ||
        `${u.title} ${u.id} ${u.domain ?? ""} ${u.description ?? ""}`
          .toLowerCase()
          .includes(needle),
    );
    return groupUnitsByDomain(list);
  }, [units.data, keyword]);
  const visibleArtifacts = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return (artifacts.data ?? []).filter(
      (artifact) =>
        !artifact.archived && (!needle || artifact.title.toLowerCase().includes(needle)),
    );
  }, [artifacts.data, keyword]);

  async function pickOfficialView(view: OfficialViewSummary): Promise<void> {
    if (busy) return;
    setBusyId(`view:${view.id}`);
    setActionError(null);
    try {
      const payload = await query.mutateAsync({ from: view.id });
      const pinForm = applySaveIntent(
        {
          ...defaultPinForm(payload),
          title: view.title,
          visibility: sharedBoard ? "shared" : "private",
        },
        reportBoard ? "snapshot" : "live",
        payload,
      );
      const artifact = await saveArtifact.mutateAsync(saveArtifactInput(payload.run_id, pinForm));
      onAdd({ artifactId: artifact.id, size: suggestTileSize(payload) });
    } catch (reason) {
      setActionError(errorText(reason) ?? "添加官方视图失败");
    } finally {
      setBusyId(null);
    }
  }

  async function pickOfficialMetric(unit: CertifiedUnitView): Promise<void> {
    if (busy) return;
    setBusyId(`unit:${unit.id}`);
    setActionError(null);
    try {
      const payload = await query.mutateAsync({ metrics: [unit.id] });
      const pinForm = applySaveIntent(
        {
          ...defaultPinForm(payload),
          title: unit.title,
          visibility: sharedBoard ? "shared" : "private",
        },
        reportBoard ? "snapshot" : "live",
        payload,
      );
      const artifact = await saveArtifact.mutateAsync(saveArtifactInput(payload.run_id, pinForm));
      onAdd({ artifactId: artifact.id, size: suggestTileSize(payload) });
    } catch (reason) {
      setActionError(errorText(reason) ?? "添加官方指标失败");
    } finally {
      setBusyId(null);
    }
  }

  const description = reportBoard
    ? "可直接选择官方视图或官方指标（将自动以「定格快照」锁定加入），或从已有的定格快照视图中选择。"
    : sharedBoard
      ? "可直接选择官方视图或官方指标（将自动设为团队共享并随月更新），或选择团队共享的已存视图。"
      : "可直接选择官方视图、官方指标一键上板，或从已存视图中添加。";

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
            className="grid grid-cols-3 gap-1 rounded-lg bg-surface-secondary p-0.5 text-xs"
            role="tablist"
          >
            {(
              [
                { id: "views", label: "官方视图", count: views.data?.length },
                { id: "metrics", label: "官方指标", count: units.data?.length },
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
            placeholder={
              tab === "views"
                ? "搜索官方视图"
                : tab === "metrics"
                  ? "搜索官方指标或业务域"
                  : "搜索已存视图"
            }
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
                      onClick={() => void pickOfficialView(view)}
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
              ) : tab === "metrics" ? (
                <>
                  {units.isPending ? <LoadingMark className="py-10" /> : null}
                  {units.data && groupedUnits.length === 0 ? (
                    <EmptyPanel text="没有匹配的官方指标" />
                  ) : null}
                  {groupedUnits.map((group) => (
                    <div className="flex flex-col gap-0.5" key={group.domain}>
                      <div className="px-2.5 pt-2 pb-0.5 font-book text-2xs text-tertiary">
                        {group.domain}
                      </div>
                      {group.units.map((unit) => (
                        <button
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-trans-5 disabled:cursor-not-allowed disabled:opacity-50 pa-focus"
                          disabled={busy}
                          key={unit.id}
                          onClick={() => void pickOfficialMetric(unit)}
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
                        onClick={() => onAdd({ artifactId: artifact.id })}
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
