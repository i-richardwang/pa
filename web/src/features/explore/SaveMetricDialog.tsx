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
import { Magpie, Alert, AlertTitle, DialogClose, Input, Textarea, toastManager } from "#/ui/index";
import { savedMetricLaunch } from "./explore_model";

/** Saves a card's single run-local metric into "My Metrics" so it can be reused or certified. */
export function SaveMetricDialog({
  payload,
  defaultTitle,
  instanceKey,
  open,
  onOpenChange,
  onSaved,
}: {
  payload: CrystalBoxPayload;
  defaultTitle: string;
  /** Unique modal instance identity so reopening the same run starts fresh. */
  instanceKey?: number | string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (next: CrystalBoxPayload) => void;
}): ReactElement {
  return (
    <Magpie.Dialog title="存为个人指标" size="lg" onOpenChange={onOpenChange} open={open}>
      {open ? (
        <SaveMetricForm
          defaultTitle={defaultTitle}
          key={instanceKey ?? payload.run_id}
          onDone={(next) => {
            onOpenChange(false);
            onSaved(next);
          }}
          payload={payload}
        />
      ) : null}
    </Magpie.Dialog>
  );
}

function SaveMetricForm({
  payload,
  defaultTitle,
  onDone,
}: {
  payload: CrystalBoxPayload;
  defaultTitle: string;
  onDone: (next: CrystalBoxPayload) => void;
}): ReactElement {
  const defineMetric = useDefineMetricMutation();
  const units = useQuery(certifiedUnitsQueryOptions);
  const client = useQueryClient();
  const openCard = useOpenCardMutation();
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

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
    if (!trimmedTitle || request.current) return;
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
    <Magpie.DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <Magpie.DialogBody>
        <div className="grid gap-4">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          {defineMetric.data ? (
            <p>
              已存为个人指标「{defineMetric.data.title}」{submitting ? "，正在打开…" : "。"}
            </p>
          ) : (
            <>
              <Magpie.Field label="名称">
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
              </Magpie.Field>
              <Magpie.Field label="业务域（可选）">
                <MetricDomainInput
                  units={units.data}
                  value={domain}
                  disabled={submitting}
                  onChange={(name) => {
                    clearError();
                    setDomain(name);
                  }}
                />
              </Magpie.Field>
              <Magpie.Field label="说明（可选）">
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
              </Magpie.Field>
            </>
          )}
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose
          render={<Magpie.Button disabled={submitting && !defineMetric.data} variant="ghost" />}
        >
          {defineMetric.data ? "返回原卡片" : "取消"}
        </DialogClose>
        <Magpie.Button
          disabled={!title.trim() || submitting}
          loading={submitting}
          type="submit"
          variant="primary"
        >
          {defineMetric.data ? (submitting ? "正在打开" : "重新打开") : "存为个人指标"}
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}
