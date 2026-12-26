import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { planSavePresentation, type SaveSource, saveSourceForPayload } from "@pa/result-view";
import { type ArtifactView, classifyPinIntent, relativeClockOf } from "@pa/server/console-protocol";
import { ChevronRightIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useSaveArtifactMutation } from "#/queries";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  UPDATE_OPTIONS,
  VISIBILITY_OPTIONS,
} from "#/shared/Choice";
import {
  applySaveIntent,
  defaultPinForm,
  PIN_LABELS,
  type PinForm,
  saveArtifactInput,
  saveTargetForPins,
} from "#/shared/saved_view";
import {
  Alert,
  AlertTitle,
  Button,
  Dialog,
  DialogClose,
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
import {
  isPresentationConflict,
  planWithConflictRecovery,
  resolveSaveSelection,
  SavePresentationChoice,
} from "./SavePresentationChoice";

type MovingWindow = PinForm["relative"];

const COMMON_WINDOWS: readonly MovingWindow[] = [
  { kind: "latest" },
  ...[3, 6, 12].map((count) => ({ kind: "trailing", count, unit: "month" }) as const),
];

function windowLabel(window: MovingWindow): string {
  if (window.kind === "latest") return "最新月";
  return window.unit === "year" ? `近 ${window.count} 年同月` : `近 ${window.count} 月`;
}

/** What opens below the fold is brought into sight. */
const reveal = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

const choicesOf = <V extends string>(labels: Record<V, string>): ChoiceOption<V>[] =>
  (Object.keys(labels) as V[]).map((value) => ({ value, label: labels[value] }));

/** Saves a card as a view that keeps up with its data or stays as it is; each pin is one step away. */
export function SaveArtifactDialog({
  payload,
  saveSource,
  instanceKey,
  open,
  onOpenChange,
  onSaved,
}: {
  payload: CrystalBoxPayload;
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource?: SaveSource;
  /** Unique modal instance identity so reopening the same run starts fresh. */
  instanceKey?: number | string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (artifact: ArtifactView) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        {open ? (
          <SaveArtifactForm
            key={instanceKey ?? payload.run_id}
            onDone={(artifact) => {
              onSaved?.(artifact);
              onOpenChange(false);
            }}
            payload={payload}
            saveSource={saveSource}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

interface SubmitFailure {
  readonly strategyKey: string;
  readonly conflict: boolean;
  readonly error: unknown;
}

function SaveArtifactForm({
  payload,
  saveSource,
  onDone,
}: {
  payload: CrystalBoxPayload;
  saveSource?: SaveSource;
  onDone: (artifact: ArtifactView) => void;
}): ReactElement {
  const fieldId = useId();
  const advancedId = useId();
  const save = useSaveArtifactMutation();
  const inFlightRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailure, setSubmitFailure] = useState<SubmitFailure | null>(null);
  const [form, setForm] = useState<PinForm>(() => defaultPinForm(payload));
  const [choiceId, setChoiceId] = useState<string>("");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const strategyKey = JSON.stringify({
    logic: form.logic_mode,
    vintage: form.vintage_mode,
    clock: form.clock_mode,
    relative: form.clock_mode === "relative" ? form.relative : null,
  });
  const failureForStrategy = submitFailure?.strategyKey === strategyKey ? submitFailure : null;

  const source = useMemo(() => saveSource ?? saveSourceForPayload(payload), [saveSource, payload]);
  const target = useMemo(() => saveTargetForPins(payload, form), [payload, form]);
  const basePlan = useMemo(() => planSavePresentation(source, target), [source, target]);
  const plan = planWithConflictRecovery(basePlan, Boolean(failureForStrategy?.conflict));
  const { selectedOption, presentation: effectivePresentation } = resolveSaveSelection(
    plan,
    choiceId,
  );

  const error = errorText(failureForStrategy?.error);
  const intent = classifyPinIntent(form, payload.trust_badge);
  // The window the card itself covers is a choice even when it is not a common one.
  const windows = new Map(
    [...COMMON_WINDOWS, relativeClockOf(payload)].map((window) => [windowLabel(window), window]),
  );
  const canFollowLogic = payload.trust_badge === "certified";

  /** Metadata edits (title/description/visibility) never wipe an active presentation conflict recovery. */
  function patchMeta(next: Pick<Partial<PinForm>, "title" | "description" | "visibility">): void {
    if (!inFlightRef.current) {
      setSubmitFailure((current) => (current?.conflict ? current : null));
    }
    setForm((current) => ({ ...current, ...next }));
  }

  /** Target strategy edits invalidate prior target failures cleanly. */
  function patchStrategy(
    next: Pick<Partial<PinForm>, "logic_mode" | "vintage_mode" | "clock_mode" | "relative">,
  ): void {
    if (!inFlightRef.current) setSubmitFailure(null);
    setForm((current) => ({ ...current, ...next }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (inFlightRef.current) return;
    const submittedStrategyKey = strategyKey;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const artifact = await save.mutateAsync(
        saveArtifactInput(payload.run_id, form, effectivePresentation),
      );
      setSubmitFailure(null);
      toastManager.add({ type: "success", title: `已存为视图「${artifact.title}」` });
      onDone(artifact);
    } catch (err) {
      // Bind failure to the exact submitted strategy key so late failures never pollute a switched target.
      setSubmitFailure({
        strategyKey: submittedStrategyKey,
        conflict: isPresentationConflict(err),
        error: err,
      });
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>存为视图</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
            <Input
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => patchMeta({ title: event.target.value })}
              value={form.title}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-description`}>说明（可选）</FieldLabel>
            <Textarea
              className="[&_textarea]:min-h-10"
              id={`${fieldId}-description`}
              maxLength={2000}
              onChange={(event) => patchMeta({ description: event.target.value })}
              rows={2}
              value={form.description ?? ""}
            />
          </Field>

          <ChoiceCards
            label="更新方式"
            onChange={(next) => {
              if (!inFlightRef.current) setSubmitFailure(null);
              setForm((current) => applySaveIntent(current, next, payload));
            }}
            options={UPDATE_OPTIONS}
            value={intent === "custom" ? undefined : intent}
          />
          <ChoiceLine
            label="谁能看"
            onChange={(visibility) => patchMeta({ visibility })}
            options={VISIBILITY_OPTIONS}
            value={form.visibility}
          />
          <SavePresentationChoice
            onChange={setChoiceId}
            plan={plan}
            selectedOption={selectedOption}
          />

          <div className="flex flex-col gap-4">
            <button
              aria-controls={advancedId}
              aria-expanded={advancedOpen}
              className="pa-focus -ml-1 inline-flex cursor-pointer items-center gap-1 self-start rounded-md px-1 text-secondary text-xs hover:text-primary"
              onClick={() => setAdvancedOpen((v) => !v)}
              type="button"
            >
              分别设置口径、数据和月份
              <ChevronRightIcon
                aria-hidden="true"
                className={cn("size-3 transition-transform", advancedOpen && "rotate-90")}
              />
            </button>
            {advancedOpen ? (
              <div className="flex scroll-mb-6 flex-col gap-4" id={advancedId} ref={reveal}>
                {canFollowLogic ? (
                  <ChoiceLine
                    label="口径"
                    onChange={(logic_mode) => patchStrategy({ logic_mode })}
                    options={choicesOf(PIN_LABELS.logic)}
                    value={form.logic_mode}
                  />
                ) : null}
                <ChoiceLine
                  label="数据"
                  onChange={(vintage_mode) => patchStrategy({ vintage_mode })}
                  options={choicesOf(PIN_LABELS.vintage)}
                  value={form.vintage_mode}
                />
                <ChoiceLine
                  label="月份"
                  onChange={(clock_mode) => patchStrategy({ clock_mode })}
                  options={choicesOf(PIN_LABELS.clock)}
                  value={form.clock_mode}
                />
                {form.clock_mode === "relative" ? (
                  <ChoiceLine
                    label="时间范围"
                    onChange={(label) => patchStrategy({ relative: windows.get(label)! })}
                    options={Array.from(windows.keys(), (label) => ({ value: label, label }))}
                    value={windowLabel(form.relative)}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button
            disabled={!form.title.trim() || submitting}
            loading={submitting}
            type="submit"
            variant="primary"
          >
            存为视图
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
