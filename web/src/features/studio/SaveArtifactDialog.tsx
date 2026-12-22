import { type ArtifactView, classifyPinIntent } from "@pa/server/console-protocol";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { ChevronDownIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useSaveArtifactMutation } from "#/queries";
import {
  applySaveIntent,
  defaultPinForm,
  PIN_LABELS,
  type PinForm,
  saveArtifactInput,
} from "#/shared/saved_view";
import {
  Alert,
  AlertTitle,
  Badge,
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

type RelativeKind = "latest" | "trailing_3" | "trailing_6" | "trailing_12";

const RELATIVE_OPTIONS: ReadonlyArray<{ value: RelativeKind; label: string }> = [
  { value: "latest", label: "始终取最新月份" },
  { value: "trailing_3", label: "滚动近 3 个月" },
  { value: "trailing_6", label: "滚动近 6 个月" },
  { value: "trailing_12", label: "滚动近 12 个月" },
];

function relativeKindOf(rel: PinForm["relative"]): RelativeKind {
  if (rel.kind === "latest") return "latest";
  if (rel.count <= 3) return "trailing_3";
  if (rel.count <= 6) return "trailing_6";
  return "trailing_12";
}

function relativeOf(kind: RelativeKind): PinForm["relative"] {
  if (kind === "latest") return { kind: "latest" };
  const count = kind === "trailing_3" ? 3 : kind === "trailing_6" ? 6 : 12;
  return { kind: "trailing", count, unit: "month" };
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
      <p className="text-2xs text-secondary leading-5">{hint}</p>
    </SheetSection>
  );
}

/** 存为视图: two natural save intents (动态追踪 vs 定格快照) with full 3-pin controls under Advanced. */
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
  const advancedId = useId();
  const save = useSaveArtifactMutation();
  const [form, setForm] = useState<PinForm>(() => defaultPinForm(payload));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const error = errorText(save.error);
  const intent = classifyPinIntent(form, payload.trust_badge);
  const relativeKind = relativeKindOf(form.relative);
  const canFollowLogic = payload.trust_badge === "certified";

  function patch(next: Partial<PinForm>): void {
    setForm((current) => ({ ...current, ...next }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (save.isPending) return;
    try {
      const artifact = await save.mutateAsync(saveArtifactInput(payload.run_id, form));
      toastManager.add({ type: "success", title: `已保存视图「${artifact.title}」` });
      onDone(artifact);
    } catch {
      // The inline alert renders the failure.
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>存为视图</DialogTitle>
        <DialogDescription>
          选择保存方式：日常看板推荐动态追踪，定稿汇报推荐定格快照。视图可在指标字典中反复打开或加入看板。
        </DialogDescription>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>视图名称</FieldLabel>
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

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-book text-primary text-xs">更新方式</span>
              {intent === "custom" ? <Badge>自定义更新规则</Badge> : null}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <button
                aria-pressed={intent === "live"}
                className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left transition-colors pa-focus ${
                  intent === "live"
                    ? "border-interactive-base bg-surface-secondary"
                    : "border-trans-10 hover:bg-trans-5"
                }`}
                onClick={() => setForm((cur) => applySaveIntent(cur, "live", payload))}
                type="button"
              >
                <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                  <RefreshCwIcon aria-hidden="true" className="size-3.5 text-secondary" />
                  动态追踪
                </span>
                <span className="text-2xs text-secondary leading-5">
                  {canFollowLogic
                    ? "随每月新数据自动滚动更新，跟随最新官方口径，适合日常经营看板。"
                    : "保留当前定制逻辑，随每月新数据自动滚动更新，适合日常经营看板。"}
                </span>
              </button>
              <button
                aria-pressed={intent === "snapshot"}
                className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left transition-colors pa-focus ${
                  intent === "snapshot"
                    ? "border-interactive-base bg-surface-secondary"
                    : "border-trans-10 hover:bg-trans-5"
                }`}
                onClick={() => setForm((cur) => applySaveIntent(cur, "snapshot", payload))}
                type="button"
              >
                <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                  <LockIcon aria-hidden="true" className="size-3.5 text-secondary" />
                  定格快照
                </span>
                <span className="text-2xs text-secondary leading-5">
                  永久锁定此刻口径、数据版本与时点，以后打开结果完全一致，适合定稿汇报。
                </span>
              </button>
            </div>
          </div>

          <PinChoice
            hint="共享后，团队成员可在看板中使用；每个人仍只能看到自己权限内的数据。"
            legend="可见范围"
            onChange={(visibility) => patch({ visibility })}
            options={{ private: "仅自己", shared: "团队共享" }}
            value={form.visibility}
          />

          <div className="border-trans-10 border-t pt-3">
            <button
              aria-controls={advancedId}
              aria-expanded={advancedOpen}
              className="inline-flex cursor-pointer items-center gap-1 font-book text-secondary text-xs hover:text-primary pa-focus"
              onClick={() => setAdvancedOpen((v) => !v)}
              type="button"
            >
              高级设置（独立控制逻辑、数据版本与观察时点）
              <ChevronDownIcon
                aria-hidden="true"
                className={`size-3.5 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
              />
            </button>
            {advancedOpen ? (
              <div
                className="mt-3 grid gap-4 rounded-lg border border-trans-10 bg-surface-secondary p-3"
                id={advancedId}
              >
                {canFollowLogic ? (
                  <PinChoice
                    hint="锁定时按保存时的逻辑版本重放；跟随时自动采用官方指标的最新认证版本。"
                    legend="逻辑"
                    onChange={(logic_mode) => patch({ logic_mode })}
                    options={PIN_LABELS.logic}
                    value={form.logic_mode}
                  />
                ) : (
                  <p className="text-2xs text-secondary leading-5">
                    当前为派生/自定义分析，将固定保存此刻的计算逻辑；认证为官方指标后可支持跟随升级。
                  </p>
                )}
                <PinChoice
                  hint="锁定时从保存时的不可变数据发布回放；最新时读取当前发布。"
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
                    onValueChange={(kind) => patch({ relative: relativeOf(kind) })}
                    value={relativeKind}
                  >
                    {RELATIVE_OPTIONS.map((option) => (
                      <RadioField key={option.value} label={option.label} value={option.value} />
                    ))}
                  </RadioGroup>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button loading={save.isPending} type="submit" variant="primary">
            保存视图
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
