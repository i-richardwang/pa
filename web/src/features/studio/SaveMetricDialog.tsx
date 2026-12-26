import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactElement,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  orgDirectoryQueryOptions,
  useDefineMetricMutation,
  useOpenCardMutation,
} from "#/queries";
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
import { savedMetricLaunch } from "./studio_model";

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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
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
      </DialogPopup>
    </Dialog>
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
  const fieldId = useId();
  const defineMetric = useDefineMetricMutation();
  const units = useQuery(certifiedUnitsQueryOptions);
  const domains = useMemo(
    () => [...new Set((units.data ?? []).flatMap((unit) => unit.domain?.trim() || []))],
    [units.data],
  );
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
    <>
      <DialogHeader>
        <DialogTitle>存为个人指标</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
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
              <Field>
                <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
                <Input
                  id={`${fieldId}-title`}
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
              <Field>
                <FieldLabel htmlFor={`${fieldId}-domain`}>业务域（可选）</FieldLabel>
                <Input
                  id={`${fieldId}-domain`}
                  disabled={submitting}
                  maxLength={60}
                  onChange={(event) => {
                    clearError();
                    setDomain(event.target.value);
                  }}
                  value={domain}
                />
              </Field>
              {domains.length > 0 ? (
                <div className="-mx-3 -mt-2 flex flex-wrap items-center md:-mx-2.5">
                  {domains.map((name) => (
                    <Button
                      aria-pressed={domain === name}
                      disabled={submitting}
                      key={name}
                      onClick={() => {
                        clearError();
                        setDomain(domain === name ? "" : name);
                      }}
                      size="xs"
                      type="button"
                      variant={domain === name ? "secondary" : "tertiary-subtle"}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
              ) : null}
              <Field>
                <FieldLabel htmlFor={`${fieldId}-description`}>说明（可选）</FieldLabel>
                <Textarea
                  className="[&_textarea]:min-h-10"
                  id={`${fieldId}-description`}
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
        </DialogPanel>
        <DialogFooter>
          <DialogClose
            render={<Button disabled={submitting && !defineMetric.data} variant="tertiary" />}
          >
            {defineMetric.data ? "返回原卡片" : "取消"}
          </DialogClose>
          <Button
            disabled={!title.trim() || submitting}
            loading={submitting}
            type="submit"
            variant="primary"
          >
            {defineMetric.data ? (submitting ? "正在打开" : "重新打开") : "存为个人指标"}
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
