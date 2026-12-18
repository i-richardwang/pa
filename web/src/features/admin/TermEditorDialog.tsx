import type { BusinessTerm, FeedbackGroup } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  useCreateTermMutation,
  useUpdateTermMutation,
  workspaceQueryOptions,
} from "#/queries";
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
  ScrollArea,
  Textarea,
  toastManager,
} from "#/ui/index";
import {
  buildTermMemberOptions,
  filterTermMemberOptions,
  formatTermAliases,
  parseTermAliases,
  TERM_MEMBER_KIND_LABELS,
} from "./term_helpers";

export type TermFeedbackPrefill = Pick<
  FeedbackGroup,
  "topic_key" | "topic_title" | "status" | "entries"
>;

type TermEditorDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  term?: BusinessTerm | null;
  feedback?: TermFeedbackPrefill | null;
};

function feedbackContextText(feedback: TermFeedbackPrefill | null | undefined): string {
  if (!feedback) return "";
  return feedback.entries
    .map((entry) => entry.detail.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);
}

export function TermEditorDialog(props: TermEditorDialogProps): ReactElement | null {
  return props.open ? (
    <TermEditorSession key={props.term?.id ?? props.feedback?.topic_key ?? "new"} {...props} />
  ) : null;
}

function TermEditorSession({
  open,
  onOpenChange,
  term,
  feedback,
}: TermEditorDialogProps): ReactElement {
  const fieldPrefix = useId();
  const editing = term ?? null;
  const createMutation = useCreateTermMutation();
  const updateMutation = useUpdateTermMutation();
  const workspaceQuery = useQuery(workspaceQueryOptions);
  const unitsQuery = useQuery(certifiedUnitsQueryOptions);

  const [name, setName] = useState(
    editing?.name ?? feedback?.topic_title ?? feedback?.entries[0]?.ask ?? "",
  );
  const [definition, setDefinition] = useState(editing?.definition ?? "");
  const [context, setContext] = useState(() => editing?.context ?? feedbackContextText(feedback));
  const [aliasesText, setAliasesText] = useState(() => formatTermAliases(editing?.aliases ?? []));
  const [memberSearch, setMemberSearch] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>(editing?.members ?? []);

  const options = useMemo(
    () => buildTermMemberOptions(workspaceQuery.data?.sources ?? [], unitsQuery.data ?? []),
    [workspaceQuery.data, unitsQuery.data],
  );
  const offlineMembers = useMemo(
    () => selectedMembers.filter((id) => editing?.member_status[id] === "offline"),
    [selectedMembers, editing],
  );
  const filteredOptions = useMemo(
    () => filterTermMemberOptions(options, memberSearch),
    [options, memberSearch],
  );

  const aliases = useMemo(() => parseTermAliases(aliasesText), [aliasesText]);
  const pending = createMutation.isPending || updateMutation.isPending;
  const canSubmit = Boolean(name.trim() && definition.trim() && offlineMembers.length === 0);

  function toggleMember(memberId: string, checked: boolean): void {
    setSelectedMembers((current) =>
      checked
        ? current.includes(memberId)
          ? current
          : [...current, memberId]
        : current.filter((item) => item !== memberId),
    );
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || pending) return;
    const fields = {
      name: name.trim(),
      definition: definition.trim(),
      context: context.trim() || null,
      aliases,
      members: selectedMembers,
    };
    try {
      const saved = editing
        ? await updateMutation.mutateAsync({ id: editing.id, patch: fields })
        : await createMutation.mutateAsync({
            ...fields,
            ...(feedback?.status === "open" ? { feedback_topic_key: feedback.topic_key } : {}),
          });
      toastManager.add({
        type: "success",
        title: editing ? `已更新术语「${saved.name}」` : `已创建术语「${saved.name}」`,
      });
      onOpenChange(false);
    } catch {
      // The inline alert renders the mutation error.
    }
  }

  const displayError = errorText(createMutation.error) ?? errorText(updateMutation.error);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `编辑术语：「${editing.name}」` : "新建业务术语"}</DialogTitle>
          <DialogDescription className="sr-only">
            维护业务术语的定义、别名与关联成员
          </DialogDescription>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-5">
            {feedback && !editing ? (
              <div className="rounded-md border border-trans-10 bg-trans-2 px-3 py-2 text-2xs text-secondary">
                {feedback.status === "open"
                  ? `保存后将同步采纳关联反馈「${feedback.topic_title}」`
                  : `基于反馈「${feedback.topic_title}」创建业务术语`}
              </div>
            ) : null}

            {displayError ? (
              <Alert variant="error">
                <AlertTitle>{displayError}</AlertTitle>
              </Alert>
            ) : null}

            <Field>
              <FieldLabel htmlFor={`${fieldPrefix}-name`}>规范术语</FieldLabel>
              <Input
                id={`${fieldPrefix}-name`}
                maxLength={300}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：核心骨干、主动离职"
                required
                value={name}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={`${fieldPrefix}-definition`}>业务定义</FieldLabel>
              <Textarea
                id={`${fieldPrefix}-definition`}
                maxLength={8000}
                onChange={(event) => setDefinition(event.target.value)}
                placeholder="描述该术语的业务口径"
                required
                rows={3}
                value={definition}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={`${fieldPrefix}-context`}>适用语境（可选）</FieldLabel>
              <Textarea
                id={`${fieldPrefix}-context`}
                maxLength={8000}
                onChange={(event) => setContext(event.target.value)}
                placeholder="补充容易混淆的边界条件、适用场景或排除项"
                rows={2}
                value={context}
              />
            </Field>

            <div className="flex flex-col gap-2">
              <Field>
                <FieldLabel htmlFor={`${fieldPrefix}-aliases`}>其他叫法（可选）</FieldLabel>
                <Input
                  id={`${fieldPrefix}-aliases`}
                  onChange={(event) => setAliasesText(event.target.value)}
                  placeholder="用顿号或逗号分隔多个叫法"
                  value={aliasesText}
                />
              </Field>
              {aliases.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {aliases.map((alias) => (
                    <Badge key={alias}>{alias}</Badge>
                  ))}
                </div>
              ) : null}
            </div>

            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="font-book text-primary text-xs">
                关联公开数据源、字段或官方指标（可选）
              </legend>

              {offlineMembers.length > 0 ? (
                <Alert variant="warning">
                  <AlertTitle>存在已下线的关联成员，请取消勾选后再保存。</AlertTitle>
                </Alert>
              ) : null}

              <Input
                aria-label="搜索关联成员"
                onChange={(event) => setMemberSearch(event.target.value)}
                placeholder="搜索数据源、字段或官方指标名称"
                size="sm"
                type="search"
                value={memberSearch}
              />

              <ScrollArea className="max-h-52 rounded-md border border-trans-10" scrollFade>
                <div className="flex flex-col gap-0.5 p-1">
                  {offlineMembers.map((memberId) => {
                    const inputId = `${fieldPrefix}-offline-${memberId}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-trans-5"
                        htmlFor={inputId}
                        key={`offline:${memberId}`}
                      >
                        <Checkbox
                          aria-label="取消已下线关联成员"
                          checked
                          id={inputId}
                          onCheckedChange={() => toggleMember(memberId, false)}
                        />
                        <span className="min-w-0 flex-1 truncate text-primary text-xs">
                          {memberId}
                        </span>
                        <Badge variant="warning">已下线</Badge>
                      </label>
                    );
                  })}

                  {filteredOptions.map((option) => {
                    const inputId = `${fieldPrefix}-member-${option.id}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-trans-5"
                        htmlFor={inputId}
                        key={option.id}
                      >
                        <Checkbox
                          aria-label={`关联${option.title}`}
                          checked={selectedMembers.includes(option.id)}
                          id={inputId}
                          onCheckedChange={(next) => toggleMember(option.id, Boolean(next))}
                        />
                        <span className="min-w-0 flex-1 truncate text-primary text-xs">
                          {option.title}
                        </span>
                        <span className="hidden max-w-32 truncate text-secondary text-2xs sm:inline">
                          {option.group}
                        </span>
                        <Badge>{TERM_MEMBER_KIND_LABELS[option.kind]}</Badge>
                      </label>
                    );
                  })}

                  {filteredOptions.length === 0 ? (
                    <p className="px-2 py-6 text-center text-secondary text-xs">
                      {workspaceQuery.isPending ? "正在加载工作区…" : "没有匹配的成员"}
                    </p>
                  ) : null}
                </div>
              </ScrollArea>
            </fieldset>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button disabled={!canSubmit} loading={pending} type="submit" variant="primary">
              保存术语
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}
