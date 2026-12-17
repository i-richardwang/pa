import type { ArtifactView, CrystalBoxPayload } from "@pa/kernel/protocol";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useSaveArtifactMutation } from "#/queries";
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
  RadioField,
  RadioGroup,
  SheetSection,
  Textarea,
  toastManager,
} from "#/ui/index";
import { defaultPinForm, PIN_LABELS, type PinForm, saveArtifactInput } from "./studio_model";

type RelativeKind = "latest" | "trailing_12" | "trailing_3";

const RELATIVE_OPTIONS: ReadonlyArray<{ value: RelativeKind; label: string }> = [
  { value: "latest", label: "始终取最新月份" },
  { value: "trailing_3", label: "滚动近 3 个月" },
  { value: "trailing_12", label: "滚动近 12 个月" },
];

function relativeOf(kind: RelativeKind): PinForm["relative"] {
  if (kind === "latest") return { kind: "latest" };
  return { kind: "trailing", count: kind === "trailing_3" ? 3 : 12, unit: "month" };
}

function PinChoice<V extends string>({
  legend,
  hint,
  value,
  options,
  onChange,
}: {
  legend: string;
  hint: string;
  value: V;
  options: Record<V, string>;
  onChange: (value: V) => void;
}): ReactElement {
  return (
    <SheetSection title={legend}>
      <RadioGroup<V> layout="wrap" onValueChange={onChange} value={value}>
        {(Object.keys(options) as V[]).map((key) => (
          <RadioField key={key} label={options[key]} value={key} />
        ))}
      </RadioGroup>
      <p className="text-secondary text-2xs leading-5">{hint}</p>
    </SheetSection>
  );
}

/** 存为卡片: the three pins decide what a later replay keeps fixed and what follows upstream. */
export function SaveArtifactDialog({
  payload,
  open,
  onOpenChange,
  onSaved,
}: {
  payload: CrystalBoxPayload;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (artifact: ArtifactView) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl">
        {open ? (
          <SaveArtifactForm
            key={payload.run_id}
            onDone={(artifact) => {
              onSaved?.(artifact);
              onOpenChange(false);
            }}
            payload={payload}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function SaveArtifactForm({
  payload,
  onDone,
}: {
  payload: CrystalBoxPayload;
  onDone: (artifact: ArtifactView) => void;
}): ReactElement {
  const fieldId = useId();
  const save = useSaveArtifactMutation();
  const [form, setForm] = useState<PinForm>(() => defaultPinForm(payload));
  const [relativeKind, setRelativeKind] = useState<RelativeKind>("latest");
  const error = errorText(save.error);

  function patch(next: Partial<PinForm>): void {
    setForm((current) => ({ ...current, ...next }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (save.isPending) return;
    try {
      const artifact = await save.mutateAsync(saveArtifactInput(payload.run_id, form));
      toastManager.add({ type: "success", title: `已存为卡片「${artifact.title}」` });
      onDone(artifact);
    } catch {
      // The inline alert renders the failure.
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>存为卡片</DialogTitle>
        <DialogDescription>
          选择这张卡片以后重放时锁定什么、跟随什么。卡片可放入画布，也可在积木库中再次打开。
        </DialogDescription>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-5">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>卡片标题</FieldLabel>
            <Input
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => patch({ title: event.target.value })}
              value={form.title}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-description`}>说明（可选）</FieldLabel>
            <Textarea
              id={`${fieldId}-description`}
              maxLength={2000}
              onChange={(event) => patch({ description: event.target.value })}
              rows={2}
              value={form.description}
            />
          </Field>
          <PinChoice
            hint="锁定时始终按保存时的逻辑版本重放；跟随时自动采用该官方积木的最新认证版本。"
            legend="逻辑"
            onChange={(logic_mode) => patch({ logic_mode })}
            options={PIN_LABELS.logic}
            value={form.logic_mode}
          />
          <PinChoice
            hint="锁定时从保存时的不可变数据发布回放，结果可复现；最新时读取当前发布。"
            legend="数据版本"
            onChange={(vintage_mode) => patch({ vintage_mode })}
            options={PIN_LABELS.vintage}
            value={form.vintage_mode}
          />
          <PinChoice
            hint="固定时始终查看保存时的观察时点；相对时点随数据水位滚动。"
            legend="观察时点"
            onChange={(clock_mode) => patch({ clock_mode })}
            options={PIN_LABELS.clock}
            value={form.clock_mode}
          />
          {form.clock_mode === "relative" ? (
            <RadioGroup<RelativeKind>
              layout="wrap"
              onValueChange={(kind) => {
                setRelativeKind(kind);
                patch({ relative: relativeOf(kind) });
              }}
              value={relativeKind}
            >
              {RELATIVE_OPTIONS.map((option) => (
                <RadioField key={option.value} label={option.label} value={option.value} />
              ))}
            </RadioGroup>
          ) : null}
          <PinChoice
            hint="共享后，团队成员可在画布中使用；每个人仍只能看到自己权限内的数据。"
            legend="可见范围"
            onChange={(visibility) => patch({ visibility })}
            options={{ private: "仅自己", shared: "团队共享" }}
            value={form.visibility}
          />
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button loading={save.isPending} type="submit" variant="primary">
            保存卡片
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
