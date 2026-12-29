import { usePageDraft } from "./page_draft";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { SaveSource } from "@pa/result-view";
import { classifyPinIntent } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useState } from "react";
import { errorText } from "#/lib/errors";
import { useSaveArtifactMutation } from "#/queries";
import { UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import {
  applySaveIntent,
  defaultPinForm,
  hasDiagnosticComparison,
  type PinForm,
} from "#/shared/saved_view";
import {
  ChoiceCards,
  ChoiceLine,
  type OverlayControl,
  DialogClose,
  Input,
  Textarea,
  toastManager,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
} from "#/ui/index";
import { useSavePresentation } from "./SavePresentationChoice";

export function SaveArtifactDialog({
  payload,
  saveSource,
  overlay,
}: {
  payload: CrystalBoxPayload;
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource: SaveSource;
  overlay: OverlayControl;
}): ReactElement {
  const save = useSaveArtifactMutation();
  return (
    <Dialog title="存为视图" size="lg" {...overlay} busy={save.isPending}>
      <SaveArtifactForm
        save={save}
        onDone={() => overlay.onOpenChange(false)}
        payload={payload}
        saveSource={saveSource}
      />
    </Dialog>
  );
}

function SaveArtifactForm({
  save,
  payload,
  saveSource,
  onDone,
}: {
  payload: CrystalBoxPayload;
  saveSource: SaveSource;
  save: ReturnType<typeof useSaveArtifactMutation>;
  onDone: () => void;
}): ReactElement {
  const submitting = save.isPending;
  const [form, setForm] = useState<PinForm>(() => defaultPinForm(payload));
  const strategyKey = classifyPinIntent(form, payload.trust_badge);
  usePageDraft(
    form.title !== payload.title ||
      (form.description ?? "") !== (payload.view_spec.description ?? "") ||
      form.visibility !== "private" ||
      strategyKey !== "live",
  );
  const diagnosticComparison = hasDiagnosticComparison(payload);
  const presentation = useSavePresentation(payload, saveSource, form, strategyKey, {
    dropComparison: diagnosticComparison,
  });
  const error = errorText(presentation.error);

  function patchMeta(next: Pick<Partial<PinForm>, "title" | "description" | "visibility">): void {
    presentation.editMetadata();
    setForm((current) => ({ ...current, ...next }));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (submitting || !form.title.trim()) return;
    await presentation.submit(async (input) => {
      const artifact = await save.mutateAsync(input);
      toastManager.add({ type: "success", title: `已存为视图「${artifact.title}」` });
      onDone();
    });
  }

  return (
    <DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <DialogBody>
        <div className="grid gap-4">
          {error ? <Alert tone="danger" title={error} role="alert" /> : null}
          {diagnosticComparison ? (
            <Alert
              tone="warning"
              title="该对比仅用于当前查看，保存视图后仅保留当前侧结果"
              role="alert"
            />
          ) : null}
          <Field label="名称">
            <Input
              maxLength={200}
              onChange={(event) => patchMeta({ title: event.target.value })}
              value={form.title}
            />
          </Field>
          <Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => patchMeta({ description: event.target.value })}
              rows={2}
              value={form.description ?? ""}
            />
          </Field>

          <ChoiceCards
            label="更新方式"
            onChange={(next) => {
              presentation.changeTarget();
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
          {presentation.options}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose disabled={submitting} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button
          unavailable={!form.title.trim() || submitting}
          loading={submitting}
          type="submit"
          variant="primary"
        >
          {diagnosticComparison ? "仅保存当前侧" : "存为视图"}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
