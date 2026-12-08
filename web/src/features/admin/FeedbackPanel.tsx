import { LoadingMark } from "@pa/result-view";
import type { CatalogDto, FeedbackGroupDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { BookPlusIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { type ReactElement, useEffect, useId, useState } from "react";
import { TermEditorDialog, type TermFeedbackPrefill } from "#/features/catalog";
import { errorText } from "#/lib/errors";
import { feedbackQueryOptions, useResolveFeedbackMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  DEFAULT_PAGE_SIZE,
  Card,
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
  ListControlBar,
  ListSegment,
  ListSegmentGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
  TablePager,
  Textarea,
  toastManager,
} from "#/ui/index";
import { formatAdminDateTime } from "./users_guard";

type FeedbackStatusFilter = "open" | "accepted" | "rejected" | "all";

const STATUS_OPTIONS: ReadonlyArray<{ value: FeedbackStatusFilter; label: string }> = [
  { value: "open", label: "待处理" },
  { value: "accepted", label: "已处理" },
  { value: "rejected", label: "已忽略" },
  { value: "all", label: "全部" },
];

const STATUS_LABEL: Record<FeedbackGroupDto["status"], string> = {
  open: "待处理",
  accepted: "已处理",
  rejected: "已忽略",
};

const STATUS_VARIANT: Record<FeedbackGroupDto["status"], "warning" | "success" | "default"> = {
  open: "warning",
  accepted: "success",
  rejected: "default",
};

const SORT_OPTIONS = [
  { value: "last_seen", label: "最近" },
  { value: "count", label: "数量" },
  { value: "status", label: "状态" },
] as const;

type ResolveTarget = {
  group: FeedbackGroupDto;
  decision: "accepted" | "rejected";
};

export function FeedbackPanel({ catalog }: { catalog: CatalogDto | null }): ReactElement {
  const [statusFilter, setStatusFilter] = useState<FeedbackStatusFilter>("open");
  const [sort, setSort] = useState<(typeof SORT_OPTIONS)[number]["value"]>("last_seen");
  const [offset, setOffset] = useState(0);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
  const [termFeedback, setTermFeedback] = useState<TermFeedbackPrefill | null>(null);

  const feedbackQuery = useQuery(
    feedbackQueryOptions({
      status: statusFilter === "all" ? undefined : statusFilter,
      limit: DEFAULT_PAGE_SIZE,
      offset,
      sort,
    }),
  );
  const page = feedbackQuery.data;
  const groups = page?.groups ?? [];
  const total = page?.total;
  const error = errorText(feedbackQuery.error);

  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total) {
      setOffset(Math.max(0, Math.ceil(total / DEFAULT_PAGE_SIZE) - 1) * DEFAULT_PAGE_SIZE);
    }
  }, [offset, total]);

  function toggleExpanded(key: string): void {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <ListControlBar
        left={
          <ListSegmentGroup label="反馈状态">
            {STATUS_OPTIONS.map((option) => (
              <ListSegment
                key={option.value}
                onClick={() => {
                  setStatusFilter(option.value);
                  setOffset(0);
                }}
                selected={statusFilter === option.value}
              >
                {option.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
        right={
          <Select
            items={SORT_OPTIONS}
            onValueChange={(next) => {
              if (next === "last_seen" || next === "count" || next === "status") {
                setSort(next);
                setOffset(0);
              }
            }}
            value={sort}
          >
            <SelectTrigger aria-label="反馈排序" className="w-28" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {SORT_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      {error ? null : feedbackQuery.isPending ? (
        <LoadingMark className="py-16" />
      ) : groups.length === 0 ? (
        <EmptyPanel
          description={
            statusFilter === "open" || statusFilter === "all"
              ? "成员提交的指标与口径反馈会显示在这里。"
              : undefined
          }
          text={
            statusFilter === "all" ? "暂无缺口反馈" : `暂无「${STATUS_LABEL[statusFilter]}」的反馈`
          }
        />
      ) : (
        <div
          className={
            feedbackQuery.isFetching ? "flex flex-col gap-3 opacity-60" : "flex flex-col gap-3"
          }
        >
          {groups.map((group) => {
            const rowKey = `${group.topic_key}:${group.status}`;
            const expanded = expandedKeys.has(rowKey);
            return (
              <Card className="gap-3 p-4" key={rowKey}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-book text-base text-primary">{group.topic_title}</h3>
                      <Badge variant={STATUS_VARIANT[group.status]}>
                        {STATUS_LABEL[group.status]}
                      </Badge>
                    </div>
                    <p className="text-secondary text-2xs tabular-nums">
                      共 {group.count} 次提交 · 最近提交 {formatAdminDateTime(group.last_seen)}
                    </p>
                    {group.callers?.length ? (
                      <p className="break-words text-secondary text-2xs">
                        提报人：
                        {group.callers
                          .map(({ name, email }) =>
                            name && email ? `${name}（${email}）` : name || email,
                          )
                          .filter(Boolean)
                          .join("、")}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {group.status !== "rejected" ? (
                      <Button
                        onClick={() =>
                          setTermFeedback({
                            topic_key: group.topic_key,
                            topic_title: group.topic_title,
                            status: group.status,
                            entries: group.entries,
                          })
                        }
                        size="compact"
                        variant="default"
                      >
                        <BookPlusIcon aria-hidden="true" />
                        转为业务术语
                      </Button>
                    ) : null}
                    {group.status === "open" ? (
                      <>
                        <Button
                          onClick={() => setResolveTarget({ group, decision: "accepted" })}
                          size="compact"
                          variant="filled"
                        >
                          <CheckIcon aria-hidden="true" />
                          标记已处理
                        </Button>
                        <Button
                          onClick={() => setResolveTarget({ group, decision: "rejected" })}
                          size="compact"
                          variant="subtle"
                        >
                          <XIcon aria-hidden="true" />
                          忽略
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>

                {group.note ? (
                  <p className="rounded-md bg-surface-tertiary px-3 py-2 text-secondary text-2xs leading-5">
                    处理说明：{group.note}
                  </p>
                ) : null}

                <div>
                  <Button
                    aria-expanded={expanded}
                    onClick={() => toggleExpanded(rowKey)}
                    size="compact"
                    variant="subtle"
                  >
                    {expanded ? (
                      <ChevronDownIcon aria-hidden="true" />
                    ) : (
                      <ChevronRightIcon aria-hidden="true" />
                    )}
                    {expanded
                      ? "收起用户提报明细"
                      : `展开用户提报明细（${group.entries.length} 条）`}
                  </Button>

                  {expanded ? (
                    <ul className="mt-2 flex flex-col gap-2 border-trans-10 border-t pt-3">
                      {group.entries.map((entry) => (
                        <li
                          className="rounded-md bg-surface-tertiary px-3 py-2 text-xs"
                          key={entry.id}
                        >
                          <p className="font-book text-primary">{entry.ask}</p>
                          {entry.detail ? (
                            <p className="mt-1 whitespace-pre-wrap text-secondary text-2xs leading-5">
                              {entry.detail}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {page && page.total > 0 ? (
        <TablePager
          offset={page.offset}
          onOffset={setOffset}
          pageSize={page.limit}
          total={page.total}
        />
      ) : null}

      <ResolveFeedbackDialog onClose={() => setResolveTarget(null)} target={resolveTarget} />

      <TermEditorDialog
        catalog={catalog}
        feedback={termFeedback}
        onOpenChange={(open) => {
          if (!open) setTermFeedback(null);
        }}
        open={termFeedback != null}
      />
    </div>
  );
}

function ResolveFeedbackDialog({
  target,
  onClose,
}: {
  target: ResolveTarget | null;
  onClose: () => void;
}): ReactElement {
  const noteId = useId();
  const resolveMutation = useResolveFeedbackMutation();
  const { reset } = resolveMutation;
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!target) return;
    reset();
    setNote(target.group.note ?? "");
  }, [target, reset]);

  const isAccept = target?.decision === "accepted";
  const error = errorText(resolveMutation.error);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!target || resolveMutation.isPending) return;
    try {
      await resolveMutation.mutateAsync({
        topic_key: target.group.topic_key,
        status: target.decision,
        note: note.trim(),
      });
      toastManager.add({
        type: "success",
        title: isAccept
          ? `已将「${target.group.topic_title}」标记为已处理`
          : `已忽略「${target.group.topic_title}」`,
      });
      onClose();
    } catch {}
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={target != null}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isAccept ? "标记反馈为已处理" : "忽略该缺口反馈"}</DialogTitle>
          <DialogDescription className="sr-only">记录反馈处置结果和说明</DialogDescription>
        </DialogHeader>
        {target ? (
          <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
            <DialogPanel className="grid gap-5">
              {error ? (
                <Alert variant="error">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              ) : null}

              <SheetSection title="反馈主题">
                <p className="font-book text-primary text-xs">{target.group.topic_title}</p>
                <p className="text-secondary text-2xs">共 {target.group.count} 次提报</p>
              </SheetSection>

              <Field>
                <FieldLabel htmlFor={noteId}>处理说明（可选）</FieldLabel>
                <Textarea
                  id={noteId}
                  maxLength={8000}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={
                    isAccept ? "记录口径确认结论或对应已补充的指标位置" : "记录暂不纳入或忽略的原因"
                  }
                  rows={3}
                  value={note}
                />
              </Field>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
              <Button
                loading={resolveMutation.isPending}
                type="submit"
                variant={isAccept ? "filled" : "danger-subtle"}
              >
                {isAccept ? "确认标记已处理" : "确认忽略"}
              </Button>
            </DialogFooter>
          </Form>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
