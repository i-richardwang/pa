import type { AccessPack, AdminCatalogSource } from "@pa/server/console-protocol";
import { ChevronDownIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateAccessPackMutation, useUpdateAccessPackMutation } from "#/queries";
import { matches } from "#/shared/catalog";
import { protectionRule } from "./governance_format";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  CheckboxField,
  Form,
  FormError,
  Hint,
  Input,
  Magpie,
  SearchInput,
  SheetSection,
  Textarea,
  toastManager,
} from "#/ui/index";
import {
  type AccessPackCatalogState,
  buildCreateAccessPackInput,
  buildUpdateAccessPackInput,
  clearPackColumns,
  configurableCatalogSources,
  createAccessPackForm,
  drilldownPiiColumns,
  formatStaleAccessPackSummary,
  hasAccessPackChanges,
  inspectStaleAccessPackRules,
  normalizeAccessPackSources,
  selectableBusinessColumns,
  selectAllPackColumns,
  summarizeAccessPack,
  togglePackColumn,
  togglePackDrilldown,
  togglePackPiiColumn,
  togglePackSource,
} from "./access_packs_helpers";

type AccessPackEditorSheetProps = {
  open: boolean;
  pack: AccessPack | null;
  catalogState: AccessPackCatalogState;
  onOpenChange: (open: boolean) => void;
};

export function AccessPackEditorSheet(props: AccessPackEditorSheetProps): ReactElement | null {
  if (!props.open) return null;
  const sessionKey = props.pack ? `${props.pack.id}@${props.pack.revision}` : "new";
  return <AccessPackEditorSession key={sessionKey} {...props} />;
}

function AccessPackEditorSession({
  open,
  pack,
  catalogState,
  onOpenChange,
}: AccessPackEditorSheetProps): ReactElement {
  const fieldPrefix = useId();
  const editing = pack ?? null;
  const createMutation = useCreateAccessPackMutation();
  const updateMutation = useUpdateAccessPackMutation();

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
      onOpenChange(false);
    } catch {
      // The form displays the server refusal message.
    }
  }

  const displayError = errorText(createMutation.error) ?? errorText(updateMutation.error);

  const [search, setSearch] = useState("");
  const visible = configurable.filter((source) => matches(search, source.title));
  const summary = readySources ? summarizeAccessPack(form, readySources) : null;

  return (
    <Magpie.Sheet
      open={open}
      onOpenChange={onOpenChange}
      busy={pending}
      title={editing ? `编辑「${editing.name}」` : "新建数据权限包"}
      description={editing?.user_count ? `保存后立即影响 ${editing.user_count} 名成员` : undefined}
    >
      <Magpie.SheetBody>
        <Form id={fieldPrefix} onSubmit={(event) => void handleSubmit(event)}>
          <div inert={pending}>
            <SheetSection>
              <div className="flex flex-col gap-3">
                <Magpie.Field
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
                </Magpie.Field>
                <Magpie.Field label="说明（可选）">
                  <Textarea
                    maxLength={1000}
                    onChange={(event) => {
                      resetMutations();
                      setForm((current) => ({ ...current, description: event.target.value }));
                    }}
                    rows={2}
                    value={form.description}
                  />
                </Magpie.Field>
              </div>
            </SheetSection>

            <SheetSection title="数据表与字段">
              {catalogState.status === "loading" ? (
                <div className="flex flex-col items-center gap-2 py-6">
                  <Magpie.Spinner aria-label="正在读取数据表" />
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
                    <Alert variant="warning">
                      <AlertTitle>
                        {sourcesDirty
                          ? "存在已失效的数据表或字段规则，请先移除后再保存规则修改"
                          : "包含已失效的数据表或字段规则"}
                      </AlertTitle>
                      <AlertDescription>
                        <ul className="list-disc space-y-1 pl-4">
                          {staleLines.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                        {!sourcesDirty && editing ? (
                          <span>仅改名称或说明会保留现有规则。修改授权前请移除失效项。</span>
                        ) : null}
                      </AlertDescription>
                      <div
                        className="-my-1 max-sm:col-start-2 max-sm:-ml-3"
                        data-slot="alert-action"
                      >
                        <Button
                          onClick={handleCleanStaleRules}
                          size="xs"
                          type="button"
                          variant="tertiary"
                        >
                          移除已失效规则
                        </Button>
                      </div>
                    </Alert>
                  ) : null}

                  {configurable.length === 0 ? (
                    <Hint>当前发布没有可配置的数据源。</Hint>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <Hint>选表即含时间、组织和主键等结构列。新增业务字段需另行勾选。</Hint>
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
                            expanded={expansion.get(source.id) ?? !multiple}
                            onExpand={(expand) =>
                              setExpansion((prev) => new Map(prev).set(source.id, expand))
                            }
                            key={source.id}
                            onChange={updateSources}
                            rule={form.sources[source.id]}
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
      </Magpie.SheetBody>
      <FormError>{displayError}</FormError>
      <Magpie.SheetFooter>
        {summary ? (
          <span aria-live="polite" className="mr-auto text-xs text-secondary tabular-nums">
            {summary.sourceCount
              ? `${summary.sourceCount} 张表 · ${summary.drilldownCount ? `${summary.drilldownCount} 张允许实名下钻` : "仅聚合"}`
              : "未授权任何表"}
          </span>
        ) : null}
        <Magpie.Button
          disabled={pending}
          onClick={() => onOpenChange(false)}
          type="button"
          variant="ghost"
        >
          取消
        </Magpie.Button>
        <Magpie.Button
          form={fieldPrefix}
          disabled={submitDisabled}
          loading={pending}
          type="submit"
          variant="primary"
        >
          {editing ? "保存权限包" : "创建权限包"}
        </Magpie.Button>
      </Magpie.SheetFooter>
    </Magpie.Sheet>
  );
}

function SourceRuleRow({
  source,
  rule,
  expanded,
  onExpand,
  fieldPrefix,
  onChange,
}: {
  source: AdminCatalogSource;
  expanded: boolean;
  onExpand: (expand: boolean) => void;
  rule: AccessPack["sources"][string] | undefined;
  fieldPrefix: string;
  onChange: (updater: (current: AccessPack["sources"]) => AccessPack["sources"]) => void;
}): ReactElement {
  const enabled = rule !== undefined;
  const [query, setQuery] = useState("");
  const detailsId = useId();
  const protection = protectionRule(source);
  const businessCols = useMemo(() => selectableBusinessColumns(source), [source]);
  const piiCols = useMemo(() => drilldownPiiColumns(source), [source]);
  const selectableNames = useMemo(
    () => new Set(businessCols.map((col) => col.name)),
    [businessCols],
  );
  const selectedCount = useMemo(
    () => (rule ? new Set(rule.columns.filter((name) => selectableNames.has(name))).size : 0),
    [rule, selectableNames],
  );
  const visible = businessCols.filter((col) => matches(query, col.title, col.name));
  const allSelected = businessCols.length > 0 && selectedCount >= businessCols.length;

  return (
    <div className="@container/source py-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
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
              {rule.drilldown ? " · 实名下钻" : ""}
            </span>
            <ChevronDownIcon aria-hidden="true" className={expanded ? "rotate-180" : ""} />
          </Button>
        ) : null}
      </div>

      {enabled && rule && expanded ? (
        <div id={detailsId} className="mt-2 flex flex-col gap-3 pl-6">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-secondary text-xs">业务字段</span>
              {businessCols.length > 0 && !query.trim() ? (
                <div className="flex items-center gap-1">
                  <Button
                    disabled={allSelected}
                    onClick={() => onChange((current) => selectAllPackColumns(current, source))}
                    size="xs"
                    type="button"
                    variant="tertiary"
                  >
                    全选当前列
                  </Button>
                  <Button
                    disabled={selectedCount === 0}
                    onClick={() =>
                      onChange((current) => clearPackColumns(current, source.id, source))
                    }
                    size="xs"
                    type="button"
                    variant="tertiary"
                  >
                    清空
                  </Button>
                </div>
              ) : null}
            </div>

            {businessCols.length > 12 && (
              <SearchInput
                aria-label={`搜索${source.title}的业务字段`}
                placeholder="搜索业务字段"
                value={query}
                onValueChange={setQuery}
              />
            )}
            {businessCols.length > 0 && !visible.length ? (
              <Hint>没有匹配的业务字段</Hint>
            ) : businessCols.length > 0 ? (
              <div className="grid gap-x-4 gap-y-2.5 text-sm @xs/source:grid-cols-2 pointer-coarse:gap-y-4">
                {visible.map((col) => (
                  <CheckboxField
                    checked={rule.columns.includes(col.name)}
                    id={`${fieldPrefix}-col-${source.id}-${col.name}`}
                    key={col.name}
                    label={<span className="wrap-anywhere">{col.title}</span>}
                    onCheckedChange={(next) =>
                      onChange((current) => togglePackColumn(current, source.id, col.name, next))
                    }
                  />
                ))}
              </div>
            ) : (
              <Hint>仅含结构列。</Hint>
            )}
          </div>

          {protection && <Hint>{protection}</Hint>}
          {source.supports_drilldown ? (
            <div className="flex flex-col gap-2 border-hairline border-t pt-3">
              <CheckboxField
                checked={rule.drilldown === true}
                className="text-sm"
                id={`${fieldPrefix}-drilldown-${source.id}`}
                label="允许受控实名明细下钻"
                onCheckedChange={(next) =>
                  onChange((current) => togglePackDrilldown(current, source, next))
                }
              />

              {rule.drilldown === true && piiCols.length > 0 ? (
                <div className="flex flex-col gap-2 pl-6">
                  <span className="font-medium text-secondary text-xs">可展示的实名字段</span>
                  <div className="grid gap-x-4 gap-y-2.5 text-sm @xs/source:grid-cols-2 pointer-coarse:gap-y-4">
                    {piiCols.map((col) => (
                      <CheckboxField
                        checked={(rule.drilldown_pii_columns ?? []).includes(col.name)}
                        id={`${fieldPrefix}-pii-${source.id}-${col.name}`}
                        key={col.name}
                        label={<span className="wrap-anywhere">{col.title}</span>}
                        onCheckedChange={(next) =>
                          onChange((current) =>
                            togglePackPiiColumn(current, source.id, col.name, next),
                          )
                        }
                      />
                    ))}
                  </div>
                  <Hint>实名字段仅在控制台单元格下钻中展示，不进入聚合结果或 AI 对话。</Hint>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
