import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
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
  Textarea,
  toastManager,
} from "#/ui/index";
import { suggestAssertion, suggestUnitId } from "./studio_model";

const UNIT_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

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
  const crystallize = useCrystallizeMutation();
  const suggested = useMemo(() => suggestAssertion(payload), [payload]);
  const [unitId, setUnitId] = useState(() => suggestUnitId(payload));
  const [title, setTitle] = useState(payload.title);
  const [description, setDescription] = useState(payload.description ?? "");
  const [version, setVersion] = useState("1.0.0");
  const [expectText, setExpectText] = useState(suggested ? String(suggested.expect) : "");
  const [diagnostics, setDiagnostics] = useState<string[]>([]);

  const expectValue = Number(expectText);
  const canSubmit = Boolean(
    suggested &&
      UNIT_ID_PATTERN.test(unitId) &&
      title.trim() &&
      version.trim() &&
      expectText.trim() &&
      Number.isFinite(expectValue),
  );
  const error = errorText(crystallize.error);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!suggested || !canSubmit || crystallize.isPending) return;
    setDiagnostics([]);
    try {
      const result = await crystallize.mutateAsync({
        run_id: payload.run_id,
        id: unitId,
        title: title.trim(),
        ...(description.trim() && { description: description.trim() }),
        version: version.trim(),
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
