import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, PlusIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  useCrystallizeMutation,
  useCertifyMetricMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  ListControlCategory,
  Button,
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
  toastManager,
} from "#/ui/index";
import { resolveDimensionTitle } from "./dimension_catalog";
import {
  LIFT_PARAM_TYPE_OPTIONS,
  type LiftParamDraft,
  type LiftParamScalarType,
  parseLiftParamDrafts,
  assertionOptions,
  liftOptions,
  suggestUnitId,
} from "./studio_model";

const UNIT_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

const TYPE_LABELS = Object.fromEntries(
  LIFT_PARAM_TYPE_OPTIONS.map((opt) => [opt.value, opt.label]),
) as Record<LiftParamScalarType, string>;

/**
 * 沉淀为官方指标 (admin only): promotes a derived/draft analysis to an immutable certified
 * metric with domain placement, live regression assertion verification, and optional AI assist.
 */
export function CrystallizeDialog({
  personal,
  payload,
  open,
  onOpenChange,
  onAskAiAssist,
}: {
  personal?: { id: string; version: string };
  payload: CrystalBoxPayload;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAskAiAssist?: () => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl">
        {open ? (
          <CrystallizeForm
            personal={personal}
            key={payload.run_id}
            onAskAiAssist={
              onAskAiAssist
                ? () => {
                    onOpenChange(false);
                    onAskAiAssist();
                  }
                : undefined
            }
            onDone={() => onOpenChange(false)}
            payload={payload}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function CrystallizeForm({
  personal,
  payload,
  onDone,
  onAskAiAssist,
}: {
  personal?: { id: string; version: string };
  payload: CrystalBoxPayload;
  onDone: () => void;
  onAskAiAssist?: () => void;
}): ReactElement {
  const fieldId = useId();
  const advancedId = useId();
  const rowSeq = useRef(0);
  const fromCard = useCrystallizeMutation();
  const certify = useCertifyMetricMutation();
  const crystallize = personal ? certify : fromCard;
  const units = useQuery(certifiedUnitsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const cells = useMemo(() => assertionOptions(payload), [payload]);
  const suggested = cells[0];
  const measures = payload.columns.filter((c) => c.role === "measure");
  const [primary, setPrimary] = useState(payload.primary_measure ?? measures[0]?.key);
  const [selected, setSelected] = useState<Record<number, string>>(
    (): Record<number, string> => (suggested ? { 0: String(suggested.expect) } : {}),
  );
  const candidates = useMemo(() => liftOptions(payload), [payload]);
  const existingDomains = useMemo(() => {
    const set = new Set<string>();
    for (const u of units.data ?? []) {
      if (u.domain?.trim()) set.add(u.domain.trim());
    }
    return [...set];
  }, [units.data]);

  const [unitId, setUnitId] = useState(() =>
    personal ? `${personal.id}_official` : suggestUnitId(payload),
  );
  const [title, setTitle] = useState(payload.title);
  const [domain, setDomain] = useState(() => {
    const parentId = payload.diff?.base.id;
    const parentDomain = parentId ? units.data?.find((u) => u.id === parentId)?.domain : undefined;
    return parentDomain ?? "";
  });
  const [description, setDescription] = useState(payload.description ?? "");
  const [version, setVersion] = useState("1");

  const [liftDrafts, setLiftDrafts] = useState<LiftParamDraft[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<string[]>([]);

  const parsedLifts = useMemo(() => parseLiftParamDrafts(liftDrafts), [liftDrafts]);
  const availableNodes = useMemo(
    () => payload.hybrid_unit.steps.map((step) => step.id).join("、"),
    [payload.hybrid_unit.steps],
  );
  const sources = workspace.data?.sources ?? [];

  const temporary = /^view_[0-9a-f]{8}$/.test(unitId);
  const canSubmit = Boolean(
    suggested &&
      UNIT_ID_PATTERN.test(unitId) &&
      title.trim() &&
      version.trim() &&
      !temporary &&
      Object.keys(selected).length > 0 &&
      Object.values(selected).every((s) => s.trim() && Number.isFinite(Number(s))) &&
      parsedLifts.ok,
  );
  const error = errorText(crystallize.error);

  function addLiftParam(): void {
    rowSeq.current += 1;
    setLiftDrafts((current) => [
      ...current,
      {
        key: `lift-${rowSeq.current}`,
        name: "",
        type: "string",
        title: "",
        valueText: "",
        nodeIdsText: "",
      },
    ]);
  }

  function updateLiftParam(key: string, patch: Partial<LiftParamDraft>): void {
    setLiftDrafts((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  }

  function removeLiftParam(key: string): void {
    setLiftDrafts((current) => current.filter((item) => item.key !== key));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!suggested || !canSubmit || !parsedLifts.ok || crystallize.isPending) return;
    setDiagnostics([]);
    try {
      const fields = {
        id: unitId,
        title: title.trim(),
        ...(domain.trim() && { domain: domain.trim() }),
        ...(description.trim() && { description: description.trim() }),
        version: version.trim(),
        ...(parsedLifts.value.length > 0 && { lift_params: parsedLifts.value }),
        primary_measure: primary,
        assertions: cells.flatMap((cell, i) =>
          selected[i] === undefined
            ? []
            : [
                {
                  ...cell,
                  id: `${cell.id}_${i}`,
                  clock: payload.clock,
                  params: payload.params,
                  expect: Number(selected[i]),
                },
              ],
        ),
        validation_clock: payload.clock,
      };
      const result = personal
        ? await certify.mutateAsync({
            ...fields,
            metric_id: personal.id,
            version_to_certify: personal.version,
          })
        : await fromCard.mutateAsync({ ...fields, run_id: payload.run_id });
      if (!result.ok) {
        setDiagnostics(result.diagnostics.map((d) => d.message));
        return;
      }
      toastManager.add({
        type: "success",
        title: `已认证为官方指标「${result.title}」`,
        description: `${result.unit_id}@${result.version}`,
      });
      onDone();
    } catch {
      // The inline alert renders the failure.
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>沉淀为官方指标</DialogTitle>
        <DialogDescription>
          认证后所有有权限的成员都能在指标字典中直接调用。系统会自动用当前数据核验回归基线，全部通过才会发布。
        </DialogDescription>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          {diagnostics.length > 0 ? (
            <Alert variant="error">
              <AlertTitle>{diagnostics.join("；")}</AlertTitle>
            </Alert>
          ) : null}
          {!suggested ? (
            <Alert variant="warning">
              <AlertTitle>这张卡片没有可用作回归基线的数值单元格，无法认证。</AlertTitle>
            </Alert>
          ) : null}

          {onAskAiAssist ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-secondary px-3 py-2 text-2xs text-secondary">
              <span>不确定如何抽取参数或编写回归断言？</span>
              <Button onClick={onAskAiAssist} size="xs" type="button" variant="secondary">
                <SparklesIcon aria-hidden="true" />让 AI 助手辅助起草
              </Button>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-title`}>指标名称</FieldLabel>
              <Input
                id={`${fieldId}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                value={title}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-domain`}>所属业务域</FieldLabel>
              <Input
                id={`${fieldId}-domain`}
                maxLength={60}
                onChange={(event) => setDomain(event.target.value)}
                placeholder="如：人员规模"
                value={domain}
              />
            </Field>
          </div>
          {existingDomains.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1 -mt-2">
              {existingDomains.map((item) => (
                <button
                  className={`cursor-pointer rounded-full border px-2 py-0.5 text-2xs pa-focus ${
                    domain === item
                      ? "border-trans-20 bg-surface-secondary font-book text-primary"
                      : "border-trans-10 text-secondary hover:bg-trans-5"
                  }`}
                  key={item}
                  onClick={() => setDomain(item)}
                  type="button"
                >
                  {item}
                </button>
              ))}
            </div>
          ) : null}

          <Field>
            <FieldLabel htmlFor={`${fieldId}-description`}>口径说明（可选）</FieldLabel>
            <Textarea
              id={`${fieldId}-description`}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Field>

          {measures.length > 1 && (
            <div>
              主要度量{" "}
              <ListControlCategory
                aria-label="主要度量"
                value={primary ?? ""}
                onValueChange={setPrimary}
                options={measures.map((m) => ({ value: m.key, label: m.title }))}
              />
            </div>
          )}
          <fieldset className="grid max-h-52 gap-2 overflow-auto rounded-xl bg-surface-secondary p-3 text-xs">
            <legend>回归断言 · 勾选单元格并核对期望值</legend>
            {cells.map((c, i) => (
              <div key={c.id + JSON.stringify(c.row_where)} className="flex items-center gap-2">
                <label className="flex-1">
                  <input
                    type="checkbox"
                    checked={selected[i] !== undefined}
                    onChange={(e) => {
                      const next = { ...selected };
                      if (e.target.checked) next[i] = String(c.expect);
                      else delete next[i];
                      setSelected(next);
                    }}
                  />{" "}
                  {measures.find((m) => m.key === c.column)?.title} ·{" "}
                  {Object.entries(c.row_where)
                    .map(([k, v]) => `${resolveDimensionTitle(k, sources)} ${v}`)
                    .join("，") || "整体"}{" "}
                  = {c.expect}
                </label>
                {selected[i] !== undefined && (
                  <input
                    className="w-24 rounded border border-trans-10 p-1"
                    aria-label={`回归基线期望值 ${i + 1}`}
                    value={selected[i]}
                    onChange={(e) => setSelected({ ...selected, [i]: e.target.value })}
                  />
                )}
              </div>
            ))}
          </fieldset>
          <div className="border-trans-10 border-t pt-3">
            <button
              aria-controls={advancedId}
              aria-expanded={advancedOpen}
              className="inline-flex cursor-pointer items-center gap-1.5 font-book text-secondary text-xs hover:text-primary pa-focus"
              onClick={() => setAdvancedOpen((v) => !v)}
              type="button"
            >
              <span>发布标识与高级设置</span>
              <span className="font-mono text-2xs text-tertiary">
                （{unitId || "待填"} · v{version || "1"}）
              </span>
              <ChevronDownIcon
                aria-hidden="true"
                className={`size-3.5 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
              />
            </button>
            {advancedOpen ? (
              <div className="mt-3 flex flex-col gap-3" id={advancedId}>
                <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-id`}>指标标识（小写 snake_case）</FieldLabel>
                    <Input
                      id={`${fieldId}-id`}
                      onChange={(event) => setUnitId(event.target.value.trim())}
                      value={unitId}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-version`}>版本</FieldLabel>
                    <Input
                      id={`${fieldId}-version`}
                      maxLength={40}
                      onChange={(event) => setVersion(event.target.value)}
                      value={version}
                    />
                  </Field>
                </div>
                {(temporary || !UNIT_ID_PATTERN.test(unitId)) && (
                  <p role="alert" className="text-negative text-xs">
                    临时视图标识或格式无效，请使用小写业务标识。
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => setUnitId(suggestUnitId(payload))}
                    >
                      采用建议 {suggestUnitId(payload)}
                    </Button>
                  </p>
                )}
                <div className="flex flex-col gap-2 rounded-lg border border-trans-10 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-book text-primary text-xs">提升字面量为参数（可选）</span>
                    <Button onClick={addLiftParam} size="xs" type="button" variant="secondary">
                      <PlusIcon aria-hidden="true" />
                      添加参数
                    </Button>
                  </div>
                  <p className="text-2xs text-secondary leading-5">
                    将分析步骤中的固定字面量提升为可调参数（原值自动作为默认值）。可用节点：
                    <span className="font-mono">{availableNodes || "—"}</span>
                  </p>
                  {candidates.map((c) => (
                    <label key={c.key} className="text-xs">
                      <input
                        type="checkbox"
                        checked={liftDrafts.some((d) => d.key === c.key)}
                        onChange={(e) =>
                          e.target.checked
                            ? setLiftDrafts([...liftDrafts, c])
                            : removeLiftParam(c.key)
                        }
                      />{" "}
                      {c.title}（{c.nodeIdsText}） · {c.valueText}
                    </label>
                  ))}
                  {liftDrafts.map((item) => (
                    <div
                      className="grid gap-2 rounded-md border border-trans-10 bg-trans-5 p-2.5"
                      key={item.key}
                    >
                      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                        <Input
                          aria-label="参数名"
                          onChange={(event) =>
                            updateLiftParam(item.key, { name: event.target.value })
                          }
                          placeholder="参数名（如 target_city）"
                          size="sm"
                          value={item.name}
                        />
                        <Input
                          aria-label="参数标题"
                          onChange={(event) =>
                            updateLiftParam(item.key, { title: event.target.value })
                          }
                          placeholder="中文标题（如 目标城市）"
                          size="sm"
                          value={item.title}
                        />
                        <Button
                          aria-label="移除参数"
                          onClick={() => removeLiftParam(item.key)}
                          size="icon-xs"
                          type="button"
                          variant="tertiary"
                        >
                          <Trash2Icon aria-hidden="true" />
                        </Button>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-[120px_1fr_1fr]">
                        <Select
                          items={LIFT_PARAM_TYPE_OPTIONS}
                          onValueChange={(next) => {
                            if (next && next in TYPE_LABELS) {
                              updateLiftParam(item.key, { type: next as LiftParamScalarType });
                            }
                          }}
                          value={item.type}
                        >
                          <SelectTrigger label="参数类型">
                            <SelectValue>{TYPE_LABELS[item.type]}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {LIFT_PARAM_TYPE_OPTIONS.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        <Input
                          aria-label="字面量原值"
                          onChange={(event) =>
                            updateLiftParam(item.key, { valueText: event.target.value })
                          }
                          placeholder="原字面量值（如 上海）"
                          size="sm"
                          value={item.valueText}
                        />
                        <Input
                          aria-label="限定节点（可选）"
                          onChange={(event) =>
                            updateLiftParam(item.key, { nodeIdsText: event.target.value })
                          }
                          placeholder="限定节点 ID（可选，逗号分隔）"
                          size="sm"
                          value={item.nodeIdsText}
                        />
                      </div>
                    </div>
                  ))}
                  {!parsedLifts.ok ? (
                    <p className="text-2xs text-negative" role="alert">
                      {parsedLifts.error}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button
            disabled={!canSubmit}
            loading={crystallize.isPending}
            type="submit"
            variant="primary"
          >
            认证并发布
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
