import type { BoardSummary } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileCheckIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  PlusIcon,
} from "lucide-react";
import {
  type FormEvent,
  type MouseEvent,
  type ReactElement,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { errorText } from "#/lib/errors";
import { boardsQueryOptions, useArchiveBoardMutation, useCreateBoardMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  DEFAULT_PAGE_SIZE,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldLabel,
  Form,
  HeaderTextAction,
  Input,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  RadioField,
  RadioGroup,
  RowMenu,
  TablePager,
  Textarea,
  toastManager,
  useSetTitlebarActions,
} from "#/ui/index";
import {
  type BoardPresetFilter,
  type BoardScope,
  filterBoards,
  PRESET_LABELS,
  SCOPE_OPTIONS,
} from "./board_model";

const SEARCH_DEBOUNCE_MS = 250;
const PRESET_FILTER_OPTIONS: ReadonlyArray<{ value: BoardPresetFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "dashboard", label: PRESET_LABELS.dashboard },
  { value: "report", label: PRESET_LABELS.report },
];
const DRIFT_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "drift", label: "有可升级视图" },
] as const;

type BoardSortKey = "updated" | "title" | "tiles";
const SORT_OPTIONS: ReadonlyArray<{ value: BoardSortKey; label: string }> = [
  { value: "updated", label: "最近更新" },
  { value: "title", label: "按名称" },
  { value: "tiles", label: "按视图数" },
];

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatUpdatedAt(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso.slice(0, 16) : DATE_TIME_FORMATTER.format(parsed);
}

function sortBoards(boards: readonly BoardSummary[], sortBy: BoardSortKey): BoardSummary[] {
  const next = [...boards];
  next.sort((a, b) => {
    if (sortBy === "title") return a.title.localeCompare(b.title, "zh-CN");
    if (sortBy === "tiles") return b.tile_count - a.tile_count;
    return b.updated_at.localeCompare(a.updated_at);
  });
  return next;
}

/** 看板画廊: executive gallery of live operating dashboards and frozen reports. */
export function BoardsListPage({
  create,
  scope,
  onScopeChange,
  onNavigateBoard,
}: {
  create?: boolean;
  scope: BoardScope;
  onScopeChange: (scope: BoardScope) => void;
  onNavigateBoard: (boardId: string) => void;
}): ReactElement {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [preset, setPreset] = useState<BoardPresetFilter>("all");
  const [driftOnly, setDriftOnly] = useState(false);
  const [sortBy, setSortBy] = useState<BoardSortKey>("updated");
  const [offset, setOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  useEffect(() => {
    if (create) {
      setCreateOpen(true);
      onScopeChange(scope);
    }
  }, [create, onScopeChange, scope]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const boardsQuery = useQuery(boardsQueryOptions({ scope, ...(search ? { search } : {}) }));
  const archive = useArchiveBoardMutation();
  const loadError = errorText(boardsQuery.error);
  const rows = useMemo(
    () => sortBoards(filterBoards(boardsQuery.data ?? [], preset, driftOnly), sortBy),
    [boardsQuery.data, preset, driftOnly, sortBy],
  );
  const safeOffset = offset >= rows.length ? 0 : offset;
  const pageRows = rows.slice(safeOffset, safeOffset + DEFAULT_PAGE_SIZE);

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction onClick={() => setCreateOpen(true)}>
          <PlusIcon aria-hidden="true" />
          新建看板
        </HeaderTextAction>
      ),
      [],
    ),
  );

  function openBoard(event: MouseEvent<HTMLAnchorElement>, boardId: string): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
    if (event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigateBoard(boardId);
  }

  return (
    <ListPageBody>
      <ListControlBar
        left={
          <>
            <ListSegmentGroup label="看板范围">
              {SCOPE_OPTIONS.map((option) => (
                <ListSegment
                  key={option.value}
                  onClick={() => {
                    setOffset(0);
                    onScopeChange(option.value);
                  }}
                  selected={scope === option.value}
                >
                  {option.label}
                </ListSegment>
              ))}
            </ListSegmentGroup>
            <ListControlCategory
              aria-label="看板类型"
              onValueChange={(next) => {
                setPreset(next);
                setOffset(0);
              }}
              options={PRESET_FILTER_OPTIONS}
              value={preset}
            />
            <ListControlCategory
              aria-label="版本状态"
              onValueChange={(next) => {
                setDriftOnly(next === "drift");
                setOffset(0);
              }}
              options={DRIFT_OPTIONS}
              value={driftOnly ? "drift" : "all"}
            />
            <ListControlCategory
              aria-label="排序方式"
              onValueChange={(next) => {
                setSortBy(next);
                setOffset(0);
              }}
              options={SORT_OPTIONS}
              value={sortBy}
            />
          </>
        }
        right={
          <ListControlSearch
            aria-label="搜索看板"
            onValueChange={setSearchInput}
            placeholder="搜索看板"
            value={searchInput}
          />
        }
      />

      <ListScrollBody>
        {loadError ? (
          <Alert className="mb-4" variant="error">
            <AlertTitle>{loadError}</AlertTitle>
          </Alert>
        ) : null}
        {boardsQuery.isPending ? (
          <LoadingMark className="py-16" />
        ) : rows.length === 0 ? (
          <EmptyPanel
            action={
              !search && preset === "all" && !driftOnly ? (
                <Button onClick={() => setCreateOpen(true)} variant="primary">
                  <PlusIcon aria-hidden="true" />
                  新建看板
                </Button>
              ) : undefined
            }
            description="把官方视图或常用分析排成经营看板，或一键冻结为可复现的定稿汇报。"
            icon={<LayoutDashboardIcon aria-hidden="true" />}
            text={search || preset !== "all" || driftOnly ? "没有匹配的看板" : "还没有看板"}
          />
        ) : (
          <>
            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {pageRows.map((row) => {
                const isReport = row.preset === "report";
                return (
                  <article
                    className="group flex flex-col justify-between gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 transition-colors hover:border-trans-20"
                    key={row.id}
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-secondary text-secondary">
                            {isReport ? (
                              <FileCheckIcon aria-hidden="true" className="size-3.5" />
                            ) : (
                              <LayoutDashboardIcon aria-hidden="true" className="size-3.5" />
                            )}
                          </span>
                          <Badge variant={isReport ? "success" : "neutral"}>
                            {PRESET_LABELS[row.preset]}
                          </Badge>
                          <Badge>{row.visibility === "shared" ? "团队共享" : "仅自己"}</Badge>
                          {row.has_drift ? <Badge variant="warning">可升级</Badge> : null}
                          {row.owner === "shared" ? <Badge>他人共享</Badge> : null}
                        </div>
                        <RowMenu label={`看板操作：${row.title}`}>
                          <MenuItem onClick={() => onNavigateBoard(row.id)}>
                            <ExternalLinkIcon aria-hidden="true" />
                            打开看板
                          </MenuItem>
                          {row.owner === "self" ? (
                            <MenuItem
                              disabled={archive.isPending}
                              onClick={() =>
                                archive.mutate(row.id, {
                                  onSuccess: () =>
                                    toastManager.add({
                                      type: "success",
                                      title: `已归档看板「${row.title}」`,
                                    }),
                                  onError: (error) =>
                                    toastManager.add({
                                      type: "error",
                                      title: errorText(error) ?? "归档看板失败",
                                    }),
                                })
                              }
                            >
                              <ArchiveIcon aria-hidden="true" />
                              归档看板
                            </MenuItem>
                          ) : null}
                        </RowMenu>
                      </div>

                      <a
                        className="line-clamp-1 font-medium text-primary text-sm hover:text-interactive-base pa-focus"
                        href={`/boards/${encodeURIComponent(row.id)}`}
                        onClick={(event) => openBoard(event, row.id)}
                      >
                        {row.title}
                      </a>
                      <p className="line-clamp-2 min-h-10 text-2xs text-secondary leading-5">
                        {row.description?.trim() ||
                          (isReport
                            ? "口径、数据与观察时点均已锁定的定稿汇报，适合管理层复盘与留档。"
                            : "跟随每月新数据自动刷新的经营看板，按权限展示组织数据。")}
                      </p>
                    </div>

                    <div aria-hidden="true" className="grid grid-cols-12 gap-0.5">
                      {row.composition?.slice(0, 6).map((t) => (
                        <span
                          key={t.id}
                          style={{ gridColumn: `${t.layout.x + 1}/ span ${t.layout.w}` }}
                          className={
                            "h-1 rounded-full " +
                            (t.kind === "artifact" ? "bg-blue-weaker" : "bg-trans-10")
                          }
                        />
                      ))}
                    </div>
                    <footer className="flex items-center justify-between gap-2 border-trans-10 border-t pt-2.5 text-2xs text-tertiary tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <LayoutGridIcon aria-hidden="true" className="size-3" />
                        {row.composition ? (
                          <>
                            {row.composition.filter((t) => t.kind === "artifact").length} 张视图 ·{" "}
                            {row.composition.filter((t) => t.kind === "markdown").length} 段文本
                          </>
                        ) : (
                          `${row.tile_count} 张视图`
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <ClockIcon aria-hidden="true" className="size-3" />
                        {formatUpdatedAt(row.updated_at)}
                      </span>
                    </footer>
                  </article>
                );
              })}
            </div>
            {rows.length > DEFAULT_PAGE_SIZE ? (
              <div className="mt-4">
                <TablePager
                  offset={safeOffset}
                  onOffset={setOffset}
                  pageSize={DEFAULT_PAGE_SIZE}
                  total={rows.length}
                />
              </div>
            ) : null}
          </>
        )}
      </ListScrollBody>

      <CreateBoardDialog
        onCreated={(board) => {
          setCreateOpen(false);
          toastManager.add({ type: "success", title: `已创建看板「${board.title}」` });
          onNavigateBoard(board.id);
        }}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
    </ListPageBody>
  );
}

function CreateBoardDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (board: { id: string; title: string }) => void;
}): ReactElement {
  const fieldId = useId();
  const createBoard = useCreateBoardMutation();
  const { reset } = createBoard;
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<"dashboard" | "report">("dashboard");
  const [visibility, setVisibility] = useState<"private" | "shared">("private");
  const formError = errorText(createBoard.error);

  useEffect(() => {
    if (!open) return;
    reset();
    setTitle("");
    setDescription("");
    setKind("dashboard");
    setVisibility("private");
  }, [open, reset]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || createBoard.isPending) return;
    try {
      onCreated(
        await createBoard.mutateAsync({
          title: trimmed,
          preset: kind,
          ...(description.trim() && { description: description.trim() }),
          visibility,
        }),
      );
    } catch {
      // Surfaced via createBoard.error.
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建看板</DialogTitle>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-4">
            {formError ? (
              <Alert variant="error">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
              <Input
                autoFocus
                id={`${fieldId}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="如：组织效能月度看板"
                required
                value={title}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-desc`}>简介（可选）</FieldLabel>
              <Textarea
                id={`${fieldId}-desc`}
                maxLength={2000}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="简要说明看板面向的读者与关注主题"
                rows={2}
                value={description}
              />
            </Field>
            <RadioGroup<"dashboard" | "report"> layout="wrap" onValueChange={setKind} value={kind}>
              <RadioField label="日常经营看板" value="dashboard" />
              <RadioField label="定稿汇报" value="report" />
            </RadioGroup>
            <RadioGroup<"private" | "shared">
              layout="wrap"
              onValueChange={setVisibility}
              value={visibility}
            >
              <RadioField label="仅自己" value="private" />
              <RadioField label="团队共享（只能放入团队共享视图）" value="shared" />
            </RadioGroup>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              disabled={!title.trim()}
              loading={createBoard.isPending}
              type="submit"
              variant="primary"
            >
              创建
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}
