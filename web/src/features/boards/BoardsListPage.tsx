import type { BoardSummary } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, ExternalLinkIcon, LayoutDashboardIcon, PlusIcon } from "lucide-react";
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
  ResourceName,
  RowMenu,
  SortableHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  toastManager,
  useSetTitlebarActions,
  useTableSort,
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

const BOARD_SORT: Record<
  "title" | "preset" | "tiles" | "updated",
  (row: BoardSummary) => string | number
> = {
  title: (row) => row.title,
  preset: (row) => row.preset,
  tiles: (row) => row.tile_count,
  updated: (row) => row.updated_at,
};

/** 看板: dashboards and frozen reports of saved views, with drift badges where a pin lags. */
export function BoardsListPage({
  scope,
  onScopeChange,
  onNavigateBoard,
}: {
  scope: BoardScope;
  onScopeChange: (scope: BoardScope) => void;
  onNavigateBoard: (boardId: string) => void;
}): ReactElement {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [preset, setPreset] = useState<BoardPresetFilter>("all");
  const [driftOnly, setDriftOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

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
  const filtered = useMemo(
    () => filterBoards(boardsQuery.data ?? [], preset, driftOnly),
    [boardsQuery.data, preset, driftOnly],
  );
  const { rows, sort, toggle } = useTableSort(filtered, BOARD_SORT);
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

  function sortBy(key: keyof typeof BOARD_SORT): void {
    setOffset(0);
    toggle(key);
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
            description="将常用视图编排成经营看板，或一键冻结为可复现的定稿汇报。"
            icon={<LayoutDashboardIcon aria-hidden="true" />}
            text={search || preset !== "all" || driftOnly ? "没有匹配的看板" : "还没有看板"}
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead k="title" label="名称" onToggle={sortBy} sort={sort} />
                  <SortableHead k="preset" label="类型" onToggle={sortBy} sort={sort} />
                  <TableHead>可见性</TableHead>
                  <SortableHead k="tiles" label="视图数" onToggle={sortBy} sort={sort} />
                  <SortableHead k="updated" label="更新时间" onToggle={sortBy} sort={sort} />
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-2">
                        <ResourceName
                          href={`/boards/${encodeURIComponent(row.id)}`}
                          onClick={(event) => openBoard(event, row.id)}
                        >
                          {row.title}
                        </ResourceName>
                        {row.has_drift ? <Badge variant="warning">可升级</Badge> : null}
                        {row.owner === "shared" ? <Badge>他人共享</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-secondary">{PRESET_LABELS[row.preset]}</TableCell>
                    <TableCell className="text-secondary">
                      {row.visibility === "shared" ? "团队共享" : "仅自己"}
                    </TableCell>
                    <TableCell className="text-secondary tabular-nums">{row.tile_count}</TableCell>
                    <TableCell className="text-secondary tabular-nums">
                      {formatUpdatedAt(row.updated_at)}
                    </TableCell>
                    <TableCell className="p-2 text-right">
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
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length > DEFAULT_PAGE_SIZE ? (
              <TablePager
                offset={safeOffset}
                onOffset={setOffset}
                pageSize={DEFAULT_PAGE_SIZE}
                total={rows.length}
              />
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
  const [visibility, setVisibility] = useState<"private" | "shared">("private");
  const formError = errorText(createBoard.error);

  useEffect(() => {
    if (!open) return;
    reset();
    setTitle("");
    setVisibility("private");
  }, [open, reset]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || createBoard.isPending) return;
    try {
      onCreated(await createBoard.mutateAsync({ title: trimmed, visibility }));
    } catch {
      // Surfaced via createBoard.error.
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-sm">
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
