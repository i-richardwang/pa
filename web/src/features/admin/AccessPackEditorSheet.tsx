import {
  grantedFields,
  normalizeAccessPackSources,
  type SourceFieldGrant,
  type AccessPack,
  type AdminCatalogSource,
  type AdminCatalogColumn,
} from "@pa/server/console-protocol";
import { ChevronDownIcon } from "lucide-react";
import {
  type FormEvent,
  type ReactElement,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { usePageDraft } from "#/shared/page_draft";
import { errorText } from "#/lib/errors";
import { useCreateAccessPackMutation, useUpdateAccessPackMutation } from "#/queries";
import { matches } from "#/shared/catalog";
import { protectionRule } from "./governance_format";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Button,
  CheckboxField,
  ChoiceLine,
  Form,
  FormError,
  Hint,
  Input,
  ListToolGroup,
  useOverlayTarget,
  SearchInput,
  SheetSection,
  Textarea,
  toastManager,
  Alert,
  Field,
  Sheet,
  SheetBody,
  SheetFooter,
  Spinner,
} from "#/ui/index";
import {
  type AccessPackCatalogState,
  buildCreateAccessPackInput,
  buildUpdateAccessPackInput,
  configurableCatalogSources,
  createAccessPackForm,
  formatStaleAccessPackSummary,
  hasAccessPackChanges,
  inspectStaleAccessPackRules,
  selectableBusinessColumns,
  type FieldAccess,
  setFieldAccess,
  summarizeGrants,
  togglePackSource,
} from "./access_packs_helpers";

type AccessPackEditorSheetProps = {
  open: boolean;
  pack: AccessPack | null;
  catalogState: AccessPackCatalogState;
  onOpenChange: (open: boolean) => void;
};

export function AccessPackEditorSheet({
  open,
  onOpenChange,
  catalogState,
  pack,
}: AccessPackEditorSheetProps): ReactElement {
  const { shown: editing, onClosed } = useOverlayTarget(pack, open);
  const createMutation = useCreateAccessPackMutation();
  const updateMutation = useUpdateAccessPackMutation();
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      busy={createMutation.isPending || updateMutation.isPending}
      title={editing ? `编辑「${editing.name}」` : "新建数据权限包"}
      description={editing?.user_count ? `保存后立即影响 ${editing.user_count} 名成员` : undefined}
    >
      <AccessPackForm
        key={editing ? `${editing.id}@${editing.revision}` : "new"}
        editing={editing}
        catalogState={catalogState}
        createMutation={createMutation}
        updateMutation={updateMutation}
        close={() => onOpenChange(false)}
      />
    </Sheet>
  );
}

function AccessPackForm({
  editing,
  catalogState,
  createMutation,
  updateMutation,
  close,
}: {
  editing: AccessPack | null;
  catalogState: AccessPackCatalogState;
  createMutation: ReturnType<typeof useCreateAccessPackMutation>;
  updateMutation: ReturnType<typeof useUpdateAccessPackMutation>;
  close: () => void;
}): ReactElement {
  const fieldPrefix = useId();
  const { reset: resetCreate } = createMutation;
  const { reset: resetUpdate } = updateMutation;
  useLayoutEffect(() => {
    resetCreate();
    resetUpdate();
  }, [resetCreate, resetUpdate]);

  const [form, setForm] = useState(() => createAccessPackForm(editing));
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [sourcesDirty, setSourcesDirty] = useState(false);

  const readySources = catalogState.status === "ready" ? catalogState.sources : null;
  const configurable = useMemo(
    () => (readySources ? configurableCatalogSources(readySources) : []),
    [readySources],
  );
  const multiple = configurable.filter((source) => editing?.sources[source.id]).length > 1;
  const stale = useMemo(
    () =>
      readySources
        ? inspectStaleAccessPackRules(form.sources, readySources)
        : { hasStaleRules: false, unknownSources: [], sourceIssues: [] },
    [form.sources, readySources],
  );
  const staleLines = useMemo(() => formatStaleAccessPackSummary(stale), [stale]);

  const pending = createMutation.isPending || updateMutation.isPending;
  const hasChanges = editing ? hasAccessPackChanges(editing, form, sourcesDirty) : true;
  usePageDraft(
    editing
      ? hasChanges
      : Boolean(form.name || form.description || Object.keys(form.sources).length),
  );
  const blockedByCatalog = !editing
    ? catalogState.status !== "ready"
    : sourcesDirty && catalogState.status !== "ready";
  const blockedByStale = sourcesDirty && stale.hasStaleRules;
  const submitDisabled = blockedByCatalog || blockedByStale || (editing !== null && !hasChanges);

  function resetMutations(): void {
    createMutation.reset();
    updateMutation.reset();
  }

  function updateSources(updater: (current: AccessPack["sources"]) => AccessPack["sources"]): void {
    resetMutations();
    setSourcesDirty(true);
    setForm((current) => ({ ...current, sources: updater(current.sources) }));
  }

  function handleCleanStaleRules(): void {
    if (!readySources) return;
    resetMutations();
    setSourcesDirty(true);
    setForm((current) => ({
      ...current,
      sources: normalizeAccessPackSources(current.sources, readySources),
    }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (pending || submitDisabled || !form.name.trim()) return;
    try {
      const saved = editing
        ? await updateMutation.mutateAsync({
            id: editing.id,
            patch: buildUpdateAccessPackInput(editing, form, {
              includeSources: sourcesDirty,
              catalogSources: readySources ?? undefined,
            }),
          })
        : await createMutation.mutateAsync(buildCreateAccessPackInput(form, readySources ?? []));
      toastManager.add({
        type: "success",
        title: editing ? `已更新数据权限包「${saved.name}」` : `已创建数据权限包「${saved.name}」`,
      });
      close();
    } catch {
      // The form displays the server refusal message.
    }
  }

  const displayError = errorText(createMutation.error) ?? errorText(updateMutation.error);

  const [search, setSearch] = useState("");
  const visible = configurable.filter((source) => matches(search, source.title));
  const grants = grantedFields([form], configurable);
  const isExpanded = (source: AdminCatalogSource) => expansion.get(source.id) ?? !multiple;
  const showIdentityNotice = visible.some(
    (source) => isExpanded(source) && grants.has(source.id) && identityColumns(source).length > 0,
  );
  const summary = readySources ? summarizeGrants(grants, configurable) : null;

  return (
    <>
      <SheetBody>
        <Form id={fieldPrefix} onSubmit={(event) => void handleSubmit(event)}>
          <div inert={pending}>
            <SheetSection>
              <div className="flex flex-col gap-3">
                <Field
                  label="名称"
                  validate={(value) => (String(value).trim() ? null : "请填写权限包名称")}
                >
                  <Input
                    maxLength={300}
                    onChange={(event) => {
                      resetMutations();
                      setForm((current) => ({ ...current, name: event.target.value }));
                    }}
                    placeholder="例如：基础人事与敬业度"
                    value={form.name}
                  />
                </Field>
                <Field label="说明（可选）">
                  <Textarea
                    maxLength={1000}
                    onChange={(event) => {
                      resetMutations();
                      setForm((current) => ({ ...current, description: event.target.value }));
                    }}
                    rows={2}
                    value={form.description}
                  />
                </Field>
              </div>
            </SheetSection>

            <SheetSection title="数据表与字段">
              {catalogState.status === "loading" ? (
                <div className="flex flex-col items-center gap-2 py-6">
                  <Spinner aria-label="正在读取数据表" />
                  <Hint>
                    {editing
                      ? "正在加载数据表目录，加载完成前仍可仅保存名称或说明。"
                      : "正在加载数据表目录，加载完成后即可配置并创建。"}
                  </Hint>
                </div>
              ) : catalogState.status === "failed" ? (
                <div className="flex flex-col gap-2">
                  <LoadFailure error={catalogState.error} retry={catalogState.retry} />
                  <Hint>
                    {editing
                      ? "目录加载失败时无法修改数据表规则，仍可仅保存名称或说明。"
                      : "请先重试加载目录后再创建数据权限包。"}
                  </Hint>
                </div>
              ) : (
                <>
                  {stale.hasStaleRules ? (
                    <Alert
                      tone="warning"
                      title={
                        sourcesDirty
                          ? "存在已失效的数据表或字段规则，请先移除后再保存规则修改"
                          : "包含已失效的数据表或字段规则"
                      }
                      description={
                        <div className="flex flex-col gap-1">
                          <ul className="list-disc space-y-1 pl-4">
                            {staleLines.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                          {!sourcesDirty && editing ? (
                            <span>仅改名称或说明会保留现有规则。修改授权前请移除失效项。</span>
                          ) : null}
                        </div>
                      }
                    >
                      <Button
                        onClick={handleCleanStaleRules}
                        size="xs"
                        type="button"
                        variant="tertiary"
                      >
                        移除已失效规则
                      </Button>
                    </Alert>
                  ) : null}

                  {configurable.length === 0 ? (
                    <Hint>当前发布没有可配置的数据源。</Hint>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <Hint>
                        选表后可按时间、组织汇总。查看名单需要对筛选和分组字段也有明细权限。
                      </Hint>
                      {showIdentityNotice && <Hint>个人标识单独授权，AI 无法查看。</Hint>}
                      {configurable.length > 5 || search ? (
                        <SearchInput
                          aria-label="搜索数据表"
                          placeholder="搜索数据表"
                          value={search}
                          onValueChange={setSearch}
                        />
                      ) : null}
                      {visible.length === 0 ? <Hint>没有匹配的数据表</Hint> : null}
                      <div className="divide-y divide-hairline">
                        {visible.map((source) => (
                          <SourceRuleRow
                            fieldPrefix={fieldPrefix}
                            expanded={isExpanded(source)}
                            onExpand={(expand) =>
                              setExpansion((prev) => new Map(prev).set(source.id, expand))
                            }
                            key={source.id}
                            onChange={updateSources}
                            fields={grants.get(source.id)}
                            source={source}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </SheetSection>
          </div>
        </Form>
      </SheetBody>
      <FormError>{displayError}</FormError>
      <SheetFooter>
        {summary ? (
          <span aria-live="polite" className="mr-auto text-xs text-secondary tabular-nums">
            {summary.sourceCount
              ? `${summary.sourceCount} 张表 · ${summary.drilldownText}`
              : "未授权任何表"}
          </span>
        ) : null}
        <Button unavailable={pending} onClick={close} type="button" variant="tertiary">
          取消
        </Button>
        <Button
          form={fieldPrefix}
          unavailable={submitDisabled}
          loading={pending}
          type="submit"
          variant="primary"
        >
          {editing ? "保存权限包" : "创建权限包"}
        </Button>
      </SheetFooter>
    </>
  );
}

const FIELD_LEVELS = [
  { value: "none", label: "不可访问" },
  { value: "analysis", label: "仅汇总" },
  { value: "records", label: "可看明细" },
] as const;
const STRUCTURAL_LEVELS = FIELD_LEVELS.slice(1);

function identityColumns(source: AdminCatalogSource) {
  return source.supports_drilldown
    ? source.columns.filter((col) => !col.hidden && (col.pii || col.identity))
    : [];
}

function SourceRuleRow({
  source,
  fields,
  expanded,
  onExpand,
  fieldPrefix,
  onChange,
}: {
  source: AdminCatalogSource;
  expanded: boolean;
  onExpand: (expand: boolean) => void;
  fields: SourceFieldGrant | undefined;
  fieldPrefix: string;
  onChange: (updater: (current: AccessPack["sources"]) => AccessPack["sources"]) => void;
}): ReactElement {
  const enabled = fields !== undefined;
  const [query, setQuery] = useState("");
  const detailsId = useId();
  const protection = protectionRule(source);
  const businessCols = useMemo(() => selectableBusinessColumns(source), [source]);
  const levelOf = (col: AdminCatalogColumn): FieldAccess =>
    fields?.records.has(col.name)
      ? "records"
      : col.structural || fields?.analysis.has(col.name)
        ? "analysis"
        : "none";
  const identifiers = identityColumns(source);
  const identified = (col: AdminCatalogColumn) =>
    col.pii ? !!fields?.pii.has(col.name) : levelOf(col) === "records";
  const selectedCount = businessCols.filter((col) => levelOf(col) !== "none").length;
  const recordCount = fields ? fields.records.size + fields.pii.size : 0;
  const shown = (col: AdminCatalogColumn) => matches(query, col.title, col.name);
  const visible = businessCols.filter(shown);
  const visibleIds = identifiers.filter(shown);
  const grant = (columns: readonly AdminCatalogColumn[], level: FieldAccess) =>
    onChange((current) => setFieldAccess(current, source, columns, level));

  return (
    <div className="@container/source py-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <CheckboxField
          checked={enabled}
          className="text-sm"
          id={`${fieldPrefix}-source-${source.id}`}
          label={<span className="font-medium text-primary wrap-anywhere">{source.title}</span>}
          onCheckedChange={(next) => {
            setQuery("");
            onExpand(true);
            onChange((current) => togglePackSource(current, source, next));
          }}
        />
        {enabled ? (
          <Button
            size="xs"
            variant="tertiary-subtle"
            aria-label={`${expanded ? "收起" : "展开"}${source.title}的字段`}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={() => onExpand(!expanded)}
          >
            <span className="tabular-nums">
              {selectedCount} / {businessCols.length} 个业务字段
              {recordCount ? ` · ${recordCount} 个明细字段` : ""}
            </span>
            <ChevronDownIcon aria-hidden="true" className={expanded ? "rotate-180" : ""} />
          </Button>
        ) : null}
      </div>

      {fields && expanded ? (
        <div id={detailsId} className="mt-2 flex flex-col gap-3">
          {protection && <Hint>{protection}</Hint>}
          {businessCols.length + identifiers.length > 12 && (
            <SearchInput
              aria-label={`搜索${source.title}的字段`}
              placeholder="搜索字段"
              value={query}
              onValueChange={setQuery}
            />
          )}
          {visibleIds.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="font-medium text-secondary text-xs">明细中的个人标识</span>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                {visibleIds.map((col) => (
                  <CheckboxField
                    checked={identified(col)}
                    id={`${fieldPrefix}-identity-${source.id}-${col.name}`}
                    key={col.name}
                    className="pointer-coarse:min-h-8 [&>label]:flex-1"
                    label={<span className="wrap-anywhere">{col.title}</span>}
                    onCheckedChange={(checked) => grant([col], checked ? "records" : "none")}
                  />
                ))}
              </div>
            </div>
          )}
          {visible.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1 border-t border-hairline pt-3">
              <span className="font-medium text-secondary text-xs">业务字段</span>
              {!query.trim() && (
                <ListToolGroup variant="framed" label="批量设置业务字段">
                  <Button
                    disabled={businessCols.every((col) => levelOf(col) === "analysis")}
                    onClick={() => grant(businessCols, "analysis")}
                    size="xs"
                    type="button"
                    variant="tertiary"
                  >
                    {source.supports_drilldown ? "全部仅汇总" : "全选当前列"}
                  </Button>
                  {source.supports_drilldown && (
                    <Button
                      disabled={businessCols.every((col) => levelOf(col) === "records")}
                      onClick={() => grant(businessCols, "records")}
                      size="xs"
                      type="button"
                      variant="tertiary"
                    >
                      全部可看明细
                    </Button>
                  )}
                  <Button
                    disabled={businessCols.every(
                      (col) => levelOf(col) === (col.structural ? "analysis" : "none"),
                    )}
                    onClick={() => grant(businessCols, "none")}
                    size="xs"
                    type="button"
                    variant="tertiary"
                  >
                    重置
                  </Button>
                </ListToolGroup>
              )}
            </div>
          )}
          {!visible.length && !visibleIds.length ? (
            <Hint>{query.trim() ? "没有匹配的字段" : "此表没有可单独配置的字段。"}</Hint>
          ) : source.supports_drilldown ? (
            <div className="flex flex-col gap-3 @min-[21rem]/source:gap-2">
              {visible.map((col) => (
                <ChoiceLine
                  key={col.name}
                  layout="adaptive"
                  label={col.title}
                  options={col.structural ? STRUCTURAL_LEVELS : FIELD_LEVELS}
                  value={levelOf(col)}
                  onChange={(level) => grant([col], level)}
                />
              ))}
            </div>
          ) : (
            <div className="grid gap-x-4 gap-y-2.5 text-sm @xs/source:grid-cols-2 pointer-coarse:gap-y-4">
              {visible.map((col) => (
                <CheckboxField
                  checked={fields.analysis.has(col.name)}
                  id={`${fieldPrefix}-col-${source.id}-${col.name}`}
                  key={col.name}
                  className="pointer-coarse:min-h-8 [&>label]:flex-1"
                  label={<span className="wrap-anywhere">{col.title}</span>}
                  onCheckedChange={(checked) => grant([col], checked ? "analysis" : "none")}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
