import { chartTitles, LoadingMark } from "@pa/result-view";
import type { PrincipalDto, QueryRunListItemDto, ReportDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, FileBarChart2Icon, FileTextIcon, HistoryIcon, PlusIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { queryRunsQueryOptions, reportsQueryOptions, useCreateReportMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Field,
  FieldError,
  FieldLabel,
  Form,
  Input,
  ListControlSearch,
  ListSegment,
  ListSegmentGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
  TextMarkdown,
  toastManager,
} from "#/ui/index";

export type AddTileTab = "reports" | "history" | "text";

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatShortTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 16);
  return DATE_TIME_FORMATTER.format(parsed);
}

function summarizeQueryRun(run: QueryRunListItemDto): string {
  const labels = run.query.columns.map(
    (col) => col.title ?? (col.kind === "calc" ? col.key : col.metric),
  );
  const dims = run.query.dimensions ?? [];
  const head = labels.slice(0, 2).join("、") + (labels.length > 2 ? " 等" : "");
  const tail = dims.length > 0 ? `按 ${dims.slice(0, 2).join(" × ")}` : "";
  return [head || "查询结果", tail].filter(Boolean).join(" · ");
}

export function AddTileBar({ onClick }: { onClick: () => void }): ReactElement {
  return (
    <button
      className="pa-focus flex h-16 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-pa-line bg-pa-wash font-normal text-base text-pa-muted transition-colors hover:border-pa-line-hover hover:bg-pa-surface hover:text-pa-fg"
      onClick={onClick}
      type="button"
    >
      <PlusIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
      添加瓦片
    </button>
  );
}

export type AddTileDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principal: PrincipalDto;
  addedReportIds: ReadonlySet<string>;
  onAddReport: (report: Pick<ReportDto, "id" | "name" | "presentation">) => void;
  onAddText: (text: string) => void;
};

export function AddTileDialog({
  open,
  onOpenChange,
  principal,
  addedReportIds,
  onAddReport,
  onAddText,
}: AddTileDialogProps): ReactElement {
  const [tab, setTab] = useState<AddTileTab>("reports");
  const [reportSearch, setReportSearch] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [selectedRun, setSelectedRun] = useState<QueryRunListItemDto | null>(null);
  const [newReportName, setNewReportName] = useState("");
  const [newReportVisibility, setNewReportVisibility] = useState<"private" | "shared">("private");
  const [textDraft, setTextDraft] = useState("");
  const [textMode, setTextMode] = useState<"write" | "preview">("write");

  const reportsQuery = useQuery({
    ...reportsQueryOptions({ scope: "all" }),
    enabled: open && tab === "reports",
  });

  const historyQuery = useQuery({
    ...queryRunsQueryOptions({ limit: 50 }),
    enabled: open && tab === "history",
  });

  const createReportMutation = useCreateReportMutation();

  function resetTransientState(): void {
    setReportSearch("");
    setHistorySearch("");
    setSelectedRun(null);
    setNewReportName("");
    setNewReportVisibility("private");
    setTextDraft("");
    setTextMode("write");
    createReportMutation.reset();
  }

  function handleOpenChange(next: boolean): void {
    if (!next) resetTransientState();
    onOpenChange(next);
  }

  const eligibleReports = useMemo(() => {
    const list = reportsQuery.data ?? [];
    const q = reportSearch.trim().toLowerCase();
    return list.filter((report) => {
      if (report.archived_at) return false;
      if (report.visibility !== "shared" && report.owner_id !== principal.userId) return false;
      if (!q) return true;
      return report.name.toLowerCase().includes(q);
    });
  }, [reportsQuery.data, reportSearch, principal.userId]);

  const filteredRuns = useMemo(() => {
    const list = historyQuery.data ?? [];
    const q = historySearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((run) => {
      const summary = summarizeQueryRun(run).toLowerCase();
      return (
        summary.includes(q) ||
        run.metadata.as_of_month.toLowerCase().includes(q) ||
        run.presentation.type.toLowerCase().includes(q)
      );
    });
  }, [historyQuery.data, historySearch]);

  function handlePickReport(report: ReportDto): void {
    if (addedReportIds.has(report.id)) return;
    onAddReport(report);
    toastManager.add({ type: "success", title: `已加入报告「${report.name}」` });
    handleOpenChange(false);
  }

  function handleSelectHistoryRun(run: QueryRunListItemDto): void {
    setSelectedRun(run);
    setNewReportName(summarizeQueryRun(run));
    setNewReportVisibility("private");
    createReportMutation.reset();
  }

  async function handleSaveHistoryRun(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = newReportName.trim();
    if (!selectedRun || !trimmed || createReportMutation.isPending) return;
    try {
      const created = await createReportMutation.mutateAsync({
        name: trimmed,
        visibility: newReportVisibility,
        query: selectedRun.query,
        presentation: selectedRun.presentation,
      });
      onAddReport(created);
      toastManager.add({ type: "success", title: `已保存为报告并加入看板「${created.name}」` });
      handleOpenChange(false);
    } catch {
      // Error surfaced via createReportMutation.error.
    }
  }

  function handleAddTextSubmit(): void {
    onAddText(textDraft);
    toastManager.add({ type: "success", title: "已添加文本卡片" });
    handleOpenChange(false);
  }

  const reportsError = errorText(reportsQuery.error);
  const historyError = errorText(historyQuery.error);
  const createError = errorText(createReportMutation.error);

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>添加瓦片</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <ListSegmentGroup label="瓦片来源">
            <ListSegment
              onClick={() => {
                setTab("reports");
                setSelectedRun(null);
              }}
              selected={tab === "reports"}
            >
              <FileBarChart2Icon aria-hidden="true" className="me-1.5 size-3.5" />
              已有报告
            </ListSegment>
            <ListSegment
              onClick={() => {
                setTab("history");
                setSelectedRun(null);
              }}
              selected={tab === "history"}
            >
              <HistoryIcon aria-hidden="true" className="me-1.5 size-3.5" />
              从查询历史添加
            </ListSegment>
            <ListSegment
              onClick={() => {
                setTab("text");
                setSelectedRun(null);
              }}
              selected={tab === "text"}
            >
              <FileTextIcon aria-hidden="true" className="me-1.5 size-3.5" />
              文本卡片
            </ListSegment>
          </ListSegmentGroup>

          {tab === "reports" ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <ListControlSearch
                  aria-label="搜索已有报告"
                  onValueChange={setReportSearch}
                  placeholder="搜索报告名称…"
                  value={reportSearch}
                />
                <span className="text-pa-faint text-xs">已在看板中的报告不可重复添加</span>
              </div>

              {reportsError ? (
                <Alert variant="error">
                  <AlertTitle>{reportsError}</AlertTitle>
                </Alert>
              ) : reportsQuery.isPending && !reportsQuery.data ? (
                <div className="py-10">
                  <LoadingMark size="small" />
                </div>
              ) : eligibleReports.length === 0 ? (
                <EmptyPanel
                  description={
                    reportSearch ? "换个关键词试试。" : "先在探索页保存报告后再添加到看板。"
                  }
                  icon={<FileBarChart2Icon aria-hidden="true" />}
                  text="没有可添加的报告"
                />
              ) : (
                <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto pr-1">
                  {eligibleReports.map((report) => {
                    const alreadyAdded = addedReportIds.has(report.id);
                    const typeLabel =
                      chartTitles[report.presentation.type] ?? report.presentation.type;
                    return (
                      <li
                        className="flex items-center justify-between gap-3 rounded-lg border border-pa-line bg-pa-bg px-3 py-2.5"
                        key={report.id}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-pa-fg text-sm">
                              {report.name}
                            </span>
                            {report.is_official ? <Badge variant="default">官方</Badge> : null}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-pa-muted text-xs">
                            <span>{typeLabel}</span>
                            <span>·</span>
                            <span>{report.visibility === "shared" ? "团队共享" : "仅自己"}</span>
                          </div>
                        </div>
                        {alreadyAdded ? (
                          <Badge variant="warning">
                            <CheckIcon aria-hidden="true" />
                            已在看板中
                          </Badge>
                        ) : (
                          <Button
                            onClick={() => handlePickReport(report)}
                            size="compact"
                            variant="default"
                          >
                            <PlusIcon aria-hidden="true" />
                            添加
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : null}

          {tab === "history" ? (
            selectedRun ? (
              <Form className="flex flex-col gap-4" onSubmit={(e) => void handleSaveHistoryRun(e)}>
                <div className="rounded-lg border border-pa-line bg-pa-canvas px-3.5 py-2.5 text-pa-muted text-xs">
                  基于历史查询（{chartTitles[selectedRun.presentation.type]} ·{" "}
                  {selectedRun.metadata.row_count} 行 · 截至 {selectedRun.metadata.as_of_month}
                  ）保存为报告并加入看板
                </div>

                <Field>
                  <FieldLabel htmlFor="history-report-name">报告名称</FieldLabel>
                  <Input
                    autoFocus
                    id="history-report-name"
                    maxLength={120}
                    onChange={(event) => setNewReportName(event.target.value)}
                    placeholder="输入报告名称"
                    required
                    value={newReportName}
                  />
                </Field>

                <Select
                  items={[
                    { label: "仅自己可见", value: "private" },
                    { label: "共享给团队", value: "shared" },
                  ]}
                  onValueChange={(value) => {
                    if (value === "private" || value === "shared") {
                      setNewReportVisibility(value);
                    }
                  }}
                  value={newReportVisibility}
                >
                  <SelectTrigger label="可见范围">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="private">仅自己可见</SelectItem>
                    <SelectItem value="shared">共享给团队</SelectItem>
                  </SelectPopup>
                </Select>

                {createError ? (
                  <Field>
                    <FieldError match>{createError}</FieldError>
                  </Field>
                ) : null}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button
                    disabled={createReportMutation.isPending}
                    onClick={() => setSelectedRun(null)}
                    variant="subtle"
                  >
                    返回列表
                  </Button>
                  <Button
                    disabled={newReportName.trim().length === 0}
                    loading={createReportMutation.isPending}
                    type="submit"
                    variant="filled"
                  >
                    保存并加入看板
                  </Button>
                </div>
              </Form>
            ) : (
              <div className="flex flex-col gap-3">
                <ListControlSearch
                  aria-label="搜索查询历史"
                  onValueChange={setHistorySearch}
                  placeholder="搜索指标、维度或期间…"
                  value={historySearch}
                />

                {historyError ? (
                  <Alert variant="error">
                    <AlertTitle>{historyError}</AlertTitle>
                  </Alert>
                ) : historyQuery.isPending && !historyQuery.data ? (
                  <div className="py-10">
                    <LoadingMark size="small" />
                  </div>
                ) : filteredRuns.length === 0 ? (
                  <EmptyPanel
                    description="在探索页运行查询后，可在此直接转为报告并加入看板。"
                    icon={<HistoryIcon aria-hidden="true" />}
                    text="暂无匹配的查询历史"
                  />
                ) : (
                  <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto pr-1">
                    {filteredRuns.map((run) => (
                      <li
                        className="flex items-center justify-between gap-3 rounded-lg border border-pa-line bg-pa-bg px-3 py-2.5"
                        key={run.run_id}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-pa-fg text-sm">
                            {summarizeQueryRun(run)}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-pa-muted text-xs tabular-nums">
                            <span>{chartTitles[run.presentation.type]}</span>
                            <span>·</span>
                            <span>{run.metadata.row_count} 行</span>
                            <span>·</span>
                            <span>{formatShortTime(run.created_at)}</span>
                          </div>
                        </div>
                        <Button
                          onClick={() => handleSelectHistoryRun(run)}
                          size="compact"
                          variant="default"
                        >
                          选择
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          ) : null}

          {tab === "text" ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <ListSegmentGroup label="文本编辑模式">
                  <ListSegment onClick={() => setTextMode("write")} selected={textMode === "write"}>
                    编写
                  </ListSegment>
                  <ListSegment
                    onClick={() => setTextMode("preview")}
                    selected={textMode === "preview"}
                  >
                    预览
                  </ListSegment>
                </ListSegmentGroup>
                <span className="text-pa-faint text-xs tabular-nums">
                  {textDraft.length} / 30000
                </span>
              </div>

              {textMode === "write" ? (
                <Textarea
                  aria-label="初始 Markdown 内容"
                  className="min-h-40"
                  maxLength={30000}
                  onChange={(event) => setTextDraft(event.target.value)}
                  placeholder="写点说明（可留空稍后编辑，支持 Markdown 标题、列表、链接、表格）"
                  value={textDraft}
                />
              ) : (
                <div className="min-h-40 rounded-lg border border-pa-line bg-pa-canvas p-4">
                  <TextMarkdown md={textDraft} />
                </div>
              )}
            </div>
          ) : null}
        </DialogPanel>
        {tab === "text" ? (
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
            <Button onClick={handleAddTextSubmit} variant="filled">
              添加文本卡片
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>关闭</DialogClose>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
