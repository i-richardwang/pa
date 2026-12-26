import type { AccessPack, AdminCatalogSource } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateAccessPackMutation, useUpdateAccessPackMutation } from "#/queries";
import { PRIVACY_TIER_LABELS } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  CheckboxField,
  DialogFooter,
  Field,
  FieldError,
  FieldLabel,
  Form,
  FormError,
  Hint,
  Input,
  Magpie,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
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
  const [sourcesDirty, setSourcesDirty] = useState(false);

  const readySources = catalogState.status === "ready" ? catalogState.sources : null;
  const configurable = useMemo(
    () => (readySources ? configurableCatalogSources(readySources) : []),
    [readySources],
  );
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

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetPopup className="max-w-2xl" side="right">
        <SheetHeader>
          <SheetTitle>{editing ? `编辑「${editing.name}」` : "新建数据权限包"}</SheetTitle>
          <SheetDescription>
            {editing?.user_count
              ? `已分配给 ${editing.user_count} 人，保存后立即生效。`
              : "按数据表配置可用字段和实名明细下钻权限。"}
          </SheetDescription>
        </SheetHeader>
        <Form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <SheetPanel>
            <SheetSection>
              <div className="flex flex-col gap-3">
                <Field validate={(value) => (String(value).trim() ? null : "请填写配置包名称")}>
                  <FieldLabel htmlFor={`${fieldPrefix}-name`}>名称</FieldLabel>
                  <Input
                    id={`${fieldPrefix}-name`}
                    maxLength={300}
                    onChange={(event) => {
                      resetMutations();
                      setForm((current) => ({ ...current, name: event.target.value }));
                    }}
                    placeholder="例如：基础人事与敬业度"
                    value={form.name}
                  />
                  <FieldError />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${fieldPrefix}-description`}>说明（可选）</FieldLabel>
                  <Textarea
                    id={`${fieldPrefix}-description`}
                    maxLength={1000}
                    onChange={(event) => {
                      resetMutations();
                      setForm((current) => ({ ...current, description: event.target.value }));
                    }}
                    placeholder="简要说明适用人群与包含的数据范围"
                    rows={2}
                    value={form.description}
                  />
                </Field>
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
                          <span>
                            仅修改名称或说明时不会改动现有规则；修改规则前请先移除已失效项。
                          </span>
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
                      <Hint>
                        勾选数据表时会包含时间、组织和主键等结构列。新增业务字段需手动授权。
                      </Hint>
                      {configurable.map((source) => (
                        <SourceRuleCard
                          fieldPrefix={fieldPrefix}
                          key={source.id}
                          onChange={updateSources}
                          rule={form.sources[source.id]}
                          source={source}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </SheetSection>
          </SheetPanel>
          <FormError>{displayError}</FormError>
          <DialogFooter className="mt-auto border-hairline border-t-0.5 pt-4">
            <Button onClick={() => onOpenChange(false)} type="button" variant="tertiary">
              取消
            </Button>
            <Button disabled={submitDisabled} loading={pending} type="submit" variant="primary">
              {editing ? "保存配置包" : "创建配置包"}
            </Button>
          </DialogFooter>
        </Form>
      </SheetPopup>
    </Sheet>
  );
}

function SourceRuleCard({
  source,
  rule,
  fieldPrefix,
  onChange,
}: {
  source: AdminCatalogSource;
  rule: AccessPack["sources"][string] | undefined;
  fieldPrefix: string;
  onChange: (updater: (current: AccessPack["sources"]) => AccessPack["sources"]) => void;
}): ReactElement {
  const enabled = rule !== undefined;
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
  const allSelected = businessCols.length > 0 && selectedCount >= businessCols.length;

  return (
    <div className="@container/source rounded-2xl border border-hairline p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CheckboxField
          checked={enabled}
          className="text-sm"
          id={`${fieldPrefix}-source-${source.id}`}
          label={
            <span className="font-medium text-primary wrap-anywhere" title={source.id}>
              {source.title}
            </span>
          }
          onCheckedChange={(next) => onChange((current) => togglePackSource(current, source, next))}
        />
        <div className="flex items-center gap-1.5">
          {source.privacy_tier === "strict_anonymous" ? (
            <Badge>{PRIVACY_TIER_LABELS[source.privacy_tier]}</Badge>
          ) : null}
          {enabled ? (
            <span className="text-secondary text-xs tabular-nums">
              已选 {selectedCount} / {businessCols.length} 列
            </span>
          ) : null}
        </div>
      </div>

      {enabled && rule ? (
        <div className="mt-3 flex flex-col gap-3 border-hairline border-t pt-3">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-secondary text-xs">可选业务字段</span>
              {businessCols.length > 0 ? (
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

            {businessCols.length > 0 ? (
              <div className="grid gap-x-4 gap-y-2.5 text-sm @sm/source:grid-cols-2 pointer-coarse:gap-y-4">
                {businessCols.map((col) => (
                  <CheckboxField
                    checked={rule.columns.includes(col.name)}
                    id={`${fieldPrefix}-col-${source.id}-${col.name}`}
                    key={col.name}
                    label={
                      <span className="wrap-anywhere" title={col.name}>
                        {col.title}
                      </span>
                    }
                    onCheckedChange={(next) =>
                      onChange((current) => togglePackColumn(current, source.id, col.name, next))
                    }
                  />
                ))}
              </div>
            ) : (
              <Hint>该表无额外可选业务字段。</Hint>
            )}
          </div>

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
                  <div className="grid gap-x-4 gap-y-2.5 text-sm @sm/source:grid-cols-2 pointer-coarse:gap-y-4">
                    {piiCols.map((col) => (
                      <CheckboxField
                        checked={(rule.drilldown_pii_columns ?? []).includes(col.name)}
                        id={`${fieldPrefix}-pii-${source.id}-${col.name}`}
                        key={col.name}
                        label={
                          <span className="wrap-anywhere" title={col.name}>
                            {col.title}
                          </span>
                        }
                        onCheckedChange={(next) =>
                          onChange((current) =>
                            togglePackPiiColumn(current, source.id, col.name, next),
                          )
                        }
                      />
                    ))}
                  </div>
                  <Hint>实名字段仅在控制台单元格明细下钻中展示，永不进入聚合结果或 AI 对话。</Hint>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
