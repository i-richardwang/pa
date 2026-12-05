import type { BusinessTermDto, CatalogDto, FeedbackGroupDto } from "@pa/semantic";
import { type ReactElement, useEffect, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateTermMutation, useUpdateTermMutation } from "#/queries";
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
  FieldDescription,
  FieldLabel,
  Form,
  Input,
  ScrollArea,
  Textarea,
  toastManager,
} from "#/ui/index";
import { formatTermAliases, parseTermAliases } from "./term_helpers";

export type TermFeedbackPrefill = Pick<
  FeedbackGroupDto,
  "topic_key" | "topic_title" | "status" | "entries"
>;

export type TermEditorDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  term?: BusinessTermDto | null;
  feedback?: TermFeedbackPrefill | null;
  catalog?: CatalogDto | null;
  onSaved?: (term: BusinessTermDto) => void;
};

type SelectableMember = {
  id: string;
  title: string;
  groupTitle: string;
  kind: "measure" | "dimension";
};

function feedbackContextText(feedback: TermFeedbackPrefill | null | undefined): string {
  if (!feedback) return "";
  return feedback.entries
    .map((entry) => entry.detail.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);
}

export function TermEditorDialog({
  open,
  onOpenChange,
  term,
  feedback,
  catalog,
  onSaved,
}: TermEditorDialogProps): ReactElement {
  const fieldPrefix = useId();
  const editing = term ?? null;
  const createMutation = useCreateTermMutation();
  const updateMutation = useUpdateTermMutation();

  const [name, setName] = useState("");
  const [definition, setDefinition] = useState("");
  const [context, setContext] = useState("");
  const [aliasesText, setAliasesText] = useState("");
  const [memberSearch, setMemberSearch] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const { reset: resetCreate } = createMutation;
  const { reset: resetUpdate } = updateMutation;

  useEffect(() => {
    if (!open) return;
    resetCreate();
    resetUpdate();
    setName(editing?.name ?? feedback?.topic_title ?? feedback?.entries[0]?.ask ?? "");
    setDefinition(editing?.definition ?? "");
    setContext(editing?.context ?? feedbackContextText(feedback));
    setAliasesText(formatTermAliases(editing?.aliases ?? []));
    setMemberSearch("");
    setSelectedMembers(editing?.members ?? []);
    setSubmitError(null);
  }, [open, editing, feedback, resetCreate, resetUpdate]);

  const selectableMembers = useMemo<SelectableMember[]>(() => {
    if (!catalog) return [];
    const domainById = new Map(catalog.domains.map((domain) => [domain.id, domain.title]));
    const groupById = new Map(catalog.dimension_groups.map((group) => [group.id, group.title]));
    const measures: SelectableMember[] = catalog.measures.map((measure) => ({
      id: measure.id,
      title: measure.title,
      groupTitle: domainById.get(measure.domain) ?? "",
      kind: "measure",
    }));
    const dimensions: SelectableMember[] = catalog.dimensions.map((dimension) => ({
      id: dimension.id,
      title: dimension.title,
      groupTitle: groupById.get(dimension.dimension_group) ?? "",
      kind: "dimension",
    }));
    return [...measures, ...dimensions];
  }, [catalog]);

  const selectableIdSet = useMemo(
    () => new Set(selectableMembers.map((member) => member.id)),
    [selectableMembers],
  );

  const domainById = useMemo(
    () => new Map((catalog?.domains ?? []).map((domain) => [domain.id, domain])),
    [catalog],
  );

  const preservedActiveDomains = useMemo(
    () =>
      selectedMembers.flatMap((memberId) => {
        if (editing?.member_status[memberId] === "offline" || selectableIdSet.has(memberId)) {
          return [];
        }
        const domain = domainById.get(memberId);
        return domain ? [domain] : [];
      }),
    [selectedMembers, editing, selectableIdSet, domainById],
  );

  const offlineSelectedMembers = useMemo(
    () =>
      selectedMembers.filter(
        (memberId) =>
          editing?.member_status[memberId] === "offline" ||
          (!selectableIdSet.has(memberId) && !domainById.has(memberId)),
      ),
    [selectedMembers, editing, selectableIdSet, domainById],
  );

  const filteredMembers = useMemo(() => {
    const needle = memberSearch.trim().toLowerCase();
    if (!needle) return selectableMembers;
    return selectableMembers.filter((member) =>
      `${member.title} ${member.groupTitle}`.toLowerCase().includes(needle),
    );
  }, [selectableMembers, memberSearch]);

  const aliases = useMemo(() => parseTermAliases(aliasesText), [aliasesText]);
  const pending = createMutation.isPending || updateMutation.isPending;
  const canSubmit = Boolean(
    name.trim() && definition.trim() && offlineSelectedMembers.length === 0,
  );

  function toggleMember(memberId: string, checked: boolean): void {
    setSelectedMembers((current) =>
      checked
        ? current.includes(memberId)
          ? current
          : [...current, memberId]
        : current.filter((item) => item !== memberId),
    );
  }

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || pending) return;
    setSubmitError(null);

    const trimmedName = name.trim();
    const trimmedDefinition = definition.trim();
    const trimmedContext = context.trim();

    try {
      const saved = editing
        ? await updateMutation.mutateAsync({
            id: editing.id,
            name: trimmedName,
            definition: trimmedDefinition,
            context: trimmedContext || null,
            aliases,
            members: selectedMembers,
          })
        : await createMutation.mutateAsync({
            name: trimmedName,
            definition: trimmedDefinition,
            ...(trimmedContext ? { context: trimmedContext } : {}),
            aliases,
            members: selectedMembers,
            ...(feedback?.status === "open" ? { feedback_topic_key: feedback.topic_key } : {}),
          });

      toastManager.add({
        type: "success",
        title: editing ? `已更新术语「${saved.name}」` : `已创建术语「${saved.name}」`,
      });
      onSaved?.(saved);
      onOpenChange(false);
    } catch (error) {
      setSubmitError(errorText(error) ?? "保存术语失败，请稍后重试");
    }
  }

  const displayError =
    submitError ?? errorText(createMutation.error) ?? errorText(updateMutation.error);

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
              <div className="rounded-md border border-pa-line bg-pa-wash px-3 py-2 text-xs text-pa-muted">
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
                placeholder="用完整、独立的中文说明该术语在业务中的准确口径。"
                required
                rows={3}
                value={definition}
              />
              <FieldDescription>
                用于统一团队和 AI 助手对业务概念的理解，无需绑定具体底表字段。
              </FieldDescription>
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

            <Field>
              <FieldLabel htmlFor={`${fieldPrefix}-aliases`}>其他叫法（可选）</FieldLabel>
              <Input
                id={`${fieldPrefix}-aliases`}
                onChange={(event) => setAliasesText(event.target.value)}
                placeholder="支持顿号（、）、逗号、分号或换行分隔"
                value={aliasesText}
              />
              {aliases.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-1">
                  {aliases.map((alias) => (
                    <Badge key={alias}>{alias}</Badge>
                  ))}
                </div>
              ) : (
                <FieldDescription>多个别名可用顿号「、」或逗号分隔。</FieldDescription>
              )}
            </Field>

            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="font-medium text-pa-fg text-sm">关联公开指标或维度（可选）</legend>
              <p className="text-pa-muted text-xs">
                仅可选当前目录中公开可见的指标与维度，帮助从术语快速定位到数据字典。
              </p>

              {offlineSelectedMembers.length > 0 ? (
                <Alert variant="warning">
                  <AlertTitle>存在已下线的关联成员，请取消勾选后再保存。</AlertTitle>
                </Alert>
              ) : null}

              <Input
                aria-label="搜索指标或维度"
                onChange={(event) => setMemberSearch(event.target.value)}
                placeholder="搜索公开指标或维度名称"
                size="sm"
                type="search"
                value={memberSearch}
              />

              <ScrollArea className="max-h-52 rounded-md border border-pa-line" scrollFade>
                <div className="flex flex-col gap-0.5 p-1">
                  {offlineSelectedMembers.map((memberId) => {
                    const inputId = `${fieldPrefix}-offline-${memberId}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-pa-surface"
                        htmlFor={inputId}
                        key={`offline:${memberId}`}
                      >
                        <Checkbox
                          aria-label="取消已下线关联成员"
                          checked
                          id={inputId}
                          onCheckedChange={() => toggleMember(memberId, false)}
                        />
                        <span className="min-w-0 flex-1 truncate text-pa-fg text-sm">
                          已下线成员
                        </span>
                        <Badge variant="warning">已下线</Badge>
                      </label>
                    );
                  })}

                  {preservedActiveDomains.map((domain) => {
                    const inputId = `${fieldPrefix}-domain-${domain.id}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-pa-surface"
                        htmlFor={inputId}
                        key={`domain:${domain.id}`}
                      >
                        <Checkbox
                          aria-label={`关联指标域${domain.title}`}
                          checked
                          id={inputId}
                          onCheckedChange={() => toggleMember(domain.id, false)}
                        />
                        <span className="min-w-0 flex-1 truncate text-pa-fg text-sm">
                          {domain.title}
                        </span>
                        <Badge>指标域</Badge>
                      </label>
                    );
                  })}

                  {filteredMembers.map((member) => {
                    const checked = selectedMembers.includes(member.id);
                    const inputId = `${fieldPrefix}-member-${member.id}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-pa-surface"
                        htmlFor={inputId}
                        key={member.id}
                      >
                        <Checkbox
                          aria-label={`关联${member.title}`}
                          checked={checked}
                          id={inputId}
                          onCheckedChange={(next) => toggleMember(member.id, Boolean(next))}
                        />
                        <span className="min-w-0 flex-1 truncate text-pa-fg text-sm">
                          {member.title}
                        </span>
                        {member.groupTitle ? (
                          <span className="hidden max-w-28 truncate text-pa-muted text-xs sm:inline">
                            {member.groupTitle}
                          </span>
                        ) : null}
                        <Badge>{member.kind === "measure" ? "指标" : "维度"}</Badge>
                      </label>
                    );
                  })}

                  {filteredMembers.length === 0 ? (
                    <p className="px-2 py-6 text-center text-pa-muted text-sm">
                      没有匹配的公开指标或维度
                    </p>
                  ) : null}
                </div>
              </ScrollArea>
            </fieldset>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
            <Button disabled={!canSubmit} loading={pending} type="submit" variant="filled">
              保存术语
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}
