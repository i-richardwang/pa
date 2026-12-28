import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { planSavePresentation, type SaveSource, saveSourceForPayload } from "@pa/result-view";
import { type ArtifactView, classifyPinIntent } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { useSaveArtifactMutation } from "#/queries";
import { UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import {
  applySaveIntent,
  defaultPinForm,
  type PinForm,
  saveArtifactInput,
  saveTargetForPins,
} from "#/shared/saved_view";
import {
  ChoiceCards,
  ChoiceLine,
  Magpie,
  Alert,
  AlertTitle,
  DialogClose,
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
    <Magpie.Dialog title="存为视图" size="lg" onOpenChange={onOpenChange} open={open}>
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
    </Magpie.Dialog>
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
  const save = useSaveArtifactMutation();
  const inFlightRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailure, setSubmitFailure] = useState<SubmitFailure | null>(null);
  const [form, setForm] = useState<PinForm>(() => defaultPinForm(payload));
  const [choiceId, setChoiceId] = useState<string>("");
  const strategyKey = classifyPinIntent(form, payload.trust_badge);
  const failureForStrategy = submitFailure?.strategyKey === strategyKey ? submitFailure : null;

  const source = useMemo(() => saveSource ?? saveSourceForPayload(payload), [saveSource, payload]);
  const target = useMemo(() => saveTargetForPins(payload, form), [payload, form]);
  const basePlan = useMemo(() => planSavePresentation(source, target), [source, target]);
  const plan = planWithConflictRecovery(basePlan, Boolean(failureForStrategy?.conflict));
  const { selectedOption, presentation: effectivePresentation } = resolveSaveSelection(
    plan,
    choiceId,
  );

  const error = failureForStrategy?.conflict ? null : errorText(failureForStrategy?.error);

  /** Metadata edits (title/description/visibility) never wipe an active presentation conflict recovery. */
  function patchMeta(next: Pick<Partial<PinForm>, "title" | "description" | "visibility">): void {
    if (!inFlightRef.current) {
      setSubmitFailure((current) => (current?.conflict ? current : null));
    }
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
    <Magpie.DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <Magpie.DialogBody>
        <div className="grid gap-4">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Magpie.Field label="名称">
            <Input
              maxLength={200}
              onChange={(event) => patchMeta({ title: event.target.value })}
              value={form.title}
            />
          </Magpie.Field>
          <Magpie.Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => patchMeta({ description: event.target.value })}
              rows={2}
              value={form.description ?? ""}
            />
          </Magpie.Field>

          <ChoiceCards
            label="更新方式"
            onChange={(next) => {
              if (!inFlightRef.current) setSubmitFailure(null);
              setForm((current) => applySaveIntent(current, next, payload));
            }}
            options={UPDATE_OPTIONS}
            value={strategyKey === "custom" ? undefined : strategyKey}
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
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose render={<Magpie.Button variant="ghost" />}>取消</DialogClose>
        <Magpie.Button
          disabled={!form.title.trim() || submitting}
          loading={submitting}
          type="submit"
          variant="primary"
        >
          存为视图
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}
