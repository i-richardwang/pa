import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCrystallizeMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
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
import {
  LIFT_PARAM_TYPE_OPTIONS,
  type LiftParamDraft,
  type LiftParamScalarType,
  parseLiftParamDrafts,
  suggestAssertion,
  suggestUnitId,
} from "./studio_model";

const UNIT_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

const TYPE_LABELS = Object.fromEntries(
  LIFT_PARAM_TYPE_OPTIONS.map((opt) => [opt.value, opt.label]),
) as Record<LiftParamScalarType, string>;

/**
 * 凝结为官方积木 (admin only): promotes a run to a certified unit. The kernel replays every
 * regression assertion against live data first and rejects the unit if any fails.
 */
export function CrystallizeDialog({
  payload,
  open,
  onOpenChange,
}: {
  payload: CrystalBoxPayload;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl">
        {open ? (
          <CrystallizeForm
            key={payload.run_id}
            onDone={() => onOpenChange(false)}
            payload={payload}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function CrystallizeForm({
  payload,
  onDone,
}: {
  payload: CrystalBoxPayload;
  onDone: () => void;
}): ReactElement {
  const fieldId = useId();
  const rowSeq = useRef(0);
  const crystallize = useCrystallizeMutation();
  const suggested = useMemo(() => suggestAssertion(payload), [payload]);
  const [unitId, setUnitId] = useState(() => suggestUnitId(payload));
  const [title, setTitle] = useState(payload.title);
  const [description, setDescription] = useState(payload.description ?? "");
  const [version, setVersion] = useState("1.0.0");
  const [expectText, setExpectText] = useState(suggested ? String(suggested.expect) : "");
  const [liftDrafts, setLiftDrafts] = useState<LiftParamDraft[]>([]);
  const [diagnostics, setDiagnostics] = useState<string[]>([]);

  const parsedLifts = useMemo(() => parseLiftParamDrafts(liftDrafts), [liftDrafts]);
  const availableNodes = useMemo(
    () => payload.hybrid_unit.steps.map((step) => step.id).join("、"),
    [payload.hybrid_unit.steps],
  );

  const expectValue = Number(expectText);
  const canSubmit = Boolean(
    suggested &&
      UNIT_ID_PATTERN.test(unitId) &&
      title.trim() &&
      version.trim() &&
      expectText.trim() &&
      Number.isFinite(expectValue) &&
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
      const result = await crystallize.mutateAsync({
        run_id: payload.run_id,
        id: unitId,
        title: title.trim(),
        ...(description.trim() && { description: description.trim() }),
        version: version.trim(),
        ...(parsedLifts.value.length > 0 && { lift_params: parsedLifts.value }),
        assertions: [
          {
            id: suggested.id,
            description: suggested.description,
            clock: payload.clock,
            ...(Object.keys(payload.params).length > 0 && { params: payload.params }),
            row_where: suggested.row_where,
            column: suggested.column,
            expect: expectValue,
          },
        ],
        validation_clock: payload.clock,
      });
      if (!result.ok) {
        setDiagnostics(result.diagnostics.map((d) => d.message));
        return;
      }
      toastManager.add({
        type: "success",
        title: `已凝结为官方积木「${result.title}」`,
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
        <DialogTitle>凝结为官方积木</DialogTitle>
        <DialogDescription>
          认证后所有成员都能在积木库中直接运行它。认证前会用当前数据回放下方的回归断言，任一不通过即拒绝。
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
              <AlertTitle>这张卡片没有可用作回归断言的数值单元格，无法认证。</AlertTitle>
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-id`}>积木标识（小写 snake_case）</FieldLabel>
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
          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>标题</FieldLabel>
            <Input
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              value={title}
            />
          </Field>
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

          <div className="flex flex-col gap-2 rounded-lg border border-trans-10 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-book text-primary text-xs">提升字面量为参数（可选）</span>
              <Button onClick={addLiftParam} size="xs" type="button" variant="secondary">
                <PlusIcon aria-hidden="true" />
                添加参数
              </Button>
            </div>
            <p className="text-secondary text-2xs leading-5">
              将分析步骤中的固定字面量提升为可调参数（原值自动作为默认值）。可用节点：
              <span className="font-mono">{availableNodes || "—"}</span>
            </p>
            {liftDrafts.map((item) => (
              <div
                className="grid gap-2 rounded-md border border-trans-10 bg-trans-5 p-2.5"
                key={item.key}
              >
                <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                  <Input
                    aria-label="参数名"
                    onChange={(event) => updateLiftParam(item.key, { name: event.target.value })}
                    placeholder="参数名（如 target_city）"
                    size="sm"
                    value={item.name}
                  />
                  <Input
                    aria-label="参数标题"
                    onChange={(event) => updateLiftParam(item.key, { title: event.target.value })}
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
              <p className="text-negative text-2xs" role="alert">
                {parsedLifts.error}
              </p>
            ) : null}
          </div>

          {suggested ? (
            <Field>
              <FieldLabel htmlFor={`${fieldId}-expect`}>
                回归断言：{suggested.description}
              </FieldLabel>
              <Input
                id={`${fieldId}-expect`}
                inputMode="decimal"
                onChange={(event) => setExpectText(event.target.value)}
                value={expectText}
              />
              <p className="text-secondary text-2xs leading-5">
                定位：
                {Object.entries(suggested.row_where)
                  .map(([key, value]) => `${key}=${String(value)}`)
                  .join("，") || "单行结果"}
              </p>
            </Field>
          ) : null}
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
