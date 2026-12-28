import type { BusinessTerm } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, type ReactNode, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { governanceQueryOptions, useCreateTermMutation, useUpdateTermMutation } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import { buildTermMemberOptions, TERM_MEMBER_KIND_LABELS } from "#/shared/terms";
import {
  Button,
  Checkbox,
  DialogClose,
  Form,
  FormError,
  Hint,
  Input,
  Magpie,
  useOverlaySession,
  SearchInput,
  ScrollArea,
  SheetSection,
  Textarea,
  toastManager,
} from "#/ui/index";
import {
  filterTermMemberOptions,
  formatTermAliases,
  linkedFirst,
  parseTermAliases,
} from "./term_helpers";

type TermEditorDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  term?: BusinessTerm | null;
};

export function TermEditorDialog(props: TermEditorDialogProps): ReactElement | null {
  return props.open ? (
    <TermEditorSession
      key={props.term ? `${props.term.id}@${props.term.revision}` : "new"}
      {...props}
    />
  ) : null;
}

function TermEditorSession({ onOpenChange, term }: TermEditorDialogProps): ReactElement {
  const session = useOverlaySession(() => onOpenChange(false));
  const fieldPrefix = useId();
  const editing = term ?? null;
  const createMutation = useCreateTermMutation();
  const updateMutation = useUpdateTermMutation();
  const governanceQuery = useQuery(governanceQueryOptions);

  const [name, setName] = useState(editing?.name ?? "");
  const [definition, setDefinition] = useState(editing?.definition ?? "");
  const [context, setContext] = useState(() => editing?.context ?? "");
  const [aliasesText, setAliasesText] = useState(() => formatTermAliases(editing?.aliases ?? []));
  const [memberSearch, setMemberSearch] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>(editing?.members ?? []);

  const options = useMemo(
    () =>
      buildTermMemberOptions(
        governanceQuery.data?.catalog_sources ?? [],
        governanceQuery.data?.catalog_metrics ?? [],
      ),
    [governanceQuery.data?.catalog_sources, governanceQuery.data?.catalog_metrics],
  );
  const offlineMembers = useMemo(
    () => selectedMembers.filter((id) => editing?.member_status[id] === "offline"),
    [selectedMembers, editing],
  );
  const filteredOptions = useMemo(
    () => filterTermMemberOptions(linkedFirst(options, editing?.members ?? []), memberSearch),
    [options, editing, memberSearch],
  );

  const aliases = useMemo(() => parseTermAliases(aliasesText), [aliasesText]);
  const pending = createMutation.isPending || updateMutation.isPending;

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
    if (pending || offlineMembers.length > 0) return;
    const fields = {
      name: name.trim(),
      definition: definition.trim(),
      context: context.trim() || null,
      aliases,
      members: selectedMembers,
    };
    try {
      const saved = editing
        ? await updateMutation.mutateAsync({
            id: editing.id,
            patch: { ...fields, revision: editing.revision },
          })
        : await createMutation.mutateAsync(fields);
      toastManager.add({
        type: "success",
        title: editing ? `已更新术语「${saved.name}」` : `已创建术语「${saved.name}」`,
      });
      session.onOpenChange(false);
    } catch {
      // The form shows why it was turned down.
    }
  }

  const displayError = errorText(createMutation.error) ?? errorText(updateMutation.error);

  return (
    <Magpie.Dialog
      title={editing ? `编辑「${editing.name}」` : "新建术语"}
      description={<span className="sr-only">术语的定义、叫法与关联内容</span>}
      busy={pending}
      disablePointerDismissal
      size="lg"
      {...session}
    >
      <Form
        className="contents"
        onChange={() => {
          createMutation.reset();
          updateMutation.reset();
        }}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <Magpie.DialogBody>
          <div inert={pending}>
            <SheetSection>
              <div className="grid gap-3 sm:grid-cols-2">
                <Magpie.Field
                  label="术语"
                  validate={(value) => (String(value).trim() ? null : "请填写术语")}
                >
                  <Input
                    id={`${fieldPrefix}-name`}
                    maxLength={300}
                    onChange={(event) => setName(event.target.value)}
                    value={name}
                  />
                </Magpie.Field>
                <Magpie.Field label="其他叫法（可选，用顿号分隔）">
                  <Input
                    id={`${fieldPrefix}-aliases`}
                    onChange={(event) => setAliasesText(event.target.value)}
                    value={aliasesText}
                  />
                </Magpie.Field>
                <Magpie.Field
                  label="定义"
                  className="sm:col-span-2"
                  validate={(value) => (String(value).trim() ? null : "请填写定义")}
                >
                  <Textarea
                    id={`${fieldPrefix}-definition`}
                    maxLength={8000}
                    onChange={(event) => setDefinition(event.target.value)}
                    rows={3}
                    value={definition}
                  />
                </Magpie.Field>
                <Magpie.Field label="适用范围与例外（可选）" className="sm:col-span-2">
                  <Textarea
                    id={`${fieldPrefix}-context`}
                    maxLength={8000}
                    onChange={(event) => setContext(event.target.value)}
                    rows={2}
                    value={context}
                  />
                </Magpie.Field>
              </div>
            </SheetSection>

            <SheetSection
              action={
                selectedMembers.length > 0 ? (
                  <span className="text-secondary text-xs tabular-nums">
                    已选 {selectedMembers.length} 项
                  </span>
                ) : null
              }
              title="关联的指标与数据（可选）"
            >
              {offlineMembers.length > 0 ? (
                <Magpie.Alert
                  tone="warning"
                  title={<>{offlineMembers.length} 项关联内容已下线，移除后才能保存。</>}
                >
                  <Button
                    onClick={() =>
                      setSelectedMembers((current) =>
                        current.filter((id) => !offlineMembers.includes(id)),
                      )
                    }
                    size="xs"
                    type="button"
                    variant="tertiary"
                  >
                    全部移除
                  </Button>
                </Magpie.Alert>
              ) : null}
              {selectedMembers.length > 0 && <Hint>仅展示查看者有权访问的内容。</Hint>}
              <SearchInput
                aria-label="搜索关联内容"
                onValueChange={setMemberSearch}
                placeholder="搜索指标、数据源或字段"
                value={memberSearch}
              />
              <ScrollArea className="-mx-2 h-52 w-auto" scrollFade>
                {offlineMembers.map((id) => (
                  <MemberOption
                    checked
                    id={`${fieldPrefix}-offline-${id}`}
                    key={`offline:${id}`}
                    note={<Magpie.Tag tone="warning">已下线</Magpie.Tag>}
                    onCheckedChange={() => toggleMember(id, false)}
                    title={id}
                  />
                ))}
                {filteredOptions.map((option) => (
                  <MemberOption
                    checked={selectedMembers.includes(option.id)}
                    id={`${fieldPrefix}-member-${option.id}`}
                    key={option.id}
                    note={
                      option.kind === "column"
                        ? `${option.group} · 字段`
                        : TERM_MEMBER_KIND_LABELS[option.kind]
                    }
                    onCheckedChange={(next) => toggleMember(option.id, next)}
                    title={option.title}
                  />
                ))}
                {governanceQuery.error ? (
                  <LoadFailure
                    error={governanceQuery.error}
                    retry={() => void governanceQuery.refetch()}
                  />
                ) : governanceQuery.isPending ? (
                  <div className="grid place-items-center py-6">
                    <Magpie.Spinner aria-label="正在读取关联内容" />
                  </div>
                ) : filteredOptions.length === 0 ? (
                  <p className="px-2 py-6 text-center text-secondary text-xs">
                    {memberSearch.trim() ? "没有匹配的内容" : "暂无可关联的内容"}
                  </p>
                ) : null}
              </ScrollArea>
            </SheetSection>
          </div>
        </Magpie.DialogBody>
        <FormError>{displayError}</FormError>
        <Magpie.DialogFooter>
          <DialogClose disabled={pending} render={<Magpie.Button variant="ghost" />}>
            取消
          </DialogClose>
          <Magpie.Button
            disabled={offlineMembers.length > 0}
            loading={pending}
            type="submit"
            variant="primary"
          >
            {editing ? "保存" : "创建术语"}
          </Magpie.Button>
        </Magpie.DialogFooter>
      </Form>
    </Magpie.Dialog>
  );
}

function MemberOption({
  id,
  title,
  note,
  checked,
  onCheckedChange,
}: {
  id: string;
  title: string;
  note: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <label
      className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-hover pointer-coarse:min-h-11"
      htmlFor={id}
    >
      <Checkbox checked={checked} id={id} onCheckedChange={onCheckedChange} />
      <span className="min-w-0 flex-1 truncate text-primary text-sm" title={title}>
        {title}
      </span>
      <span className="max-w-[45%] shrink-0 truncate text-secondary text-xs">{note}</span>
    </label>
  );
}
