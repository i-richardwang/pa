import { MetricDomainInput } from "#/shared/MetricDomainInput";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  orgDirectoryQueryOptions,
  useDefineMetricMutation,
  useOpenCardMutation,
} from "#/queries";
import {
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
import { savedMetricLaunch } from "./explore_model";

/** Saves a card's single run-local metric into "My Metrics" so it can be reused or certified. */
export function SaveMetricDialog({
  payload,
  defaultTitle,
  overlay,
  onSaved,
}: {
  payload: CrystalBoxPayload;
  defaultTitle: string;
  overlay: OverlayControl;
  onSaved: (next: CrystalBoxPayload) => void;
}): ReactElement {
  return (
    <Dialog title="存为个人指标" size="lg" {...overlay}>
      <SaveMetricForm
        open={overlay.open}
        defaultTitle={defaultTitle}
        onDone={(next) => {
          overlay.onOpenChange(false);
          onSaved(next);
        }}
        payload={payload}
      />
    </Dialog>
  );
}

function SaveMetricForm({
  open,
  payload,
  defaultTitle,
  onDone,
}: {
  payload: CrystalBoxPayload;
  defaultTitle: string;
  open: boolean;
  onDone: (next: CrystalBoxPayload) => void;
}): ReactElement {
  const defineMetric = useDefineMetricMutation();
  const units = useQuery(certifiedUnitsQueryOptions);
  const client = useQueryClient();
  const openCard = useOpenCardMutation();
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (open) return () => request.current?.abort();
  }, [open]);

  const [title, setTitle] = useState(defaultTitle);
  const [domain, setDomain] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);

  const error = errorText(submitError);

  function clearError(): void {
    if (!request.current) setSubmitError(null);
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!open || !trimmedTitle || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmedDomain = domain.trim();
      const trimmedDescription = description.trim();
      // Once the write commits, retry only the first read, never the definition.
      const saved =
        defineMetric.data ??
        (await defineMetric.mutateAsync({
          from_run: { run_id: payload.run_id },
          title: trimmedTitle,
          ...(trimmedDomain && { domain: trimmedDomain }),
          ...(trimmedDescription && { description: trimmedDescription }),
        }));
      if (signal.aborted) return;
      const { org_scope, compare_to } = payload.view_spec;
      const directory =
        org_scope ||
        (typeof compare_to === "object" && "org_scope" in compare_to && compare_to.org_scope)
          ? await client.fetchQuery({ ...orgDirectoryQueryOptions, staleTime: 0 })
          : undefined;
      if (signal.aborted) return;
      const next = await openCard.mutateAsync({
        launch: savedMetricLaunch(payload, saved, directory),
        signal,
      });
      if (signal.aborted) return;
      toastManager.add({ type: "success", title: `已存为个人指标「${saved.title}」` });
      onDone(next.payload);
    } catch (err) {
      if (!signal.aborted) setSubmitError(err);
    } finally {
      request.current = null;
      if (!signal.aborted) setSubmitting(false);
    }
  }

  return (
    <DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <DialogBody>
        <div className="grid gap-4">
          {error ? <Alert tone="danger" title={error} role="alert" /> : null}
          {defineMetric.data ? (
            <p>
              已存为个人指标「{defineMetric.data.title}」{submitting ? "，正在打开…" : "。"}
            </p>
          ) : (
            <>
              <Field label="名称">
                <Input
                  disabled={submitting}
                  maxLength={200}
                  onChange={(event) => {
                    clearError();
                    setTitle(event.target.value);
                  }}
                  required
                  value={title}
                />
              </Field>
              <Field label="业务域（可选）">
                <MetricDomainInput
                  units={units.data}
                  value={domain}
                  disabled={submitting}
                  onChange={(name) => {
                    clearError();
                    setDomain(name);
                  }}
                />
              </Field>
              <Field label="说明（可选）">
                <Textarea
                  className="[&_textarea]:min-h-10"
                  disabled={submitting}
                  maxLength={2000}
                  onChange={(event) => {
                    clearError();
                    setDescription(event.target.value);
                  }}
                  rows={2}
                  value={description}
                />
              </Field>
            </>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose
          disabled={submitting && !defineMetric.data}
          render={<Button variant="tertiary" />}
        >
          {defineMetric.data ? "返回原卡片" : "取消"}
        </DialogClose>
        <Button
          unavailable={!title.trim() || submitting}
          loading={submitting}
          type="submit"
          variant="primary"
        >
          {defineMetric.data ? (submitting ? "正在打开" : "重新打开") : "存为个人指标"}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
