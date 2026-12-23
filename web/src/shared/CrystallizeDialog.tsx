import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import {
  type FormEvent,
  type ReactElement,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  useCertifyMetricMutation,
  useCrystallizeMutation,
} from "#/queries";
import {
  Alert,
  AlertDescription,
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
  Hint,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
  Textarea,
  toastManager,
} from "#/ui/index";
import { CrystallizeChecks } from "./CrystallizeChecks";
import { CrystallizeParams } from "./CrystallizeParams";
import {
  assertionLabels,
  assertionOptions,
  type CheckedValues,
  checkedAssertions,
  type FailedChecks,
  failedChecks,
  isUnitId,
  type LiftParamDraft,
  liftOptions,
  parseLiftParamDrafts,
  publishBlocker,
  suggestUnitId,
} from "./crystallize";

type CrystallizeProps = {
  /** The named metric being promoted; without one the card's own recipe is. */
  personal?: { id: string; version: string };
  payload: CrystalBoxPayload;
  onAskAiAssist?: () => void;
};

/**
 * Publishes an analysis as an official metric (administrators only). A published version is
 * immutable, so it is checked against numbers the administrator vouches for first. The numbers may
 * still be computing when it opens.
 */
export function CrystallizeDialog({
  open,
  onOpenChange,
  onAskAiAssist,
  payload,
  personal,
}: Omit<CrystallizeProps, "payload"> & {
  payload: CrystalBoxPayload | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const nameField = useRef<HTMLInputElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl" initialFocus={nameField}>
        <DialogHeader>
          <DialogTitle>存为官方指标</DialogTitle>
        </DialogHeader>
        {!open ? null : !payload ? (
          <LoadingMark className="pt-6 pb-16" />
        ) : (
          <CrystallizeForm
            key={payload.run_id}
            onAskAiAssist={
              onAskAiAssist
                ? () => {
                    onOpenChange(false);
                    onAskAiAssist();
                  }
                : undefined
            }
            nameField={nameField}
            onDone={() => onOpenChange(false)}
            payload={payload}
            personal={personal}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CrystallizeForm({
  personal,
  payload,
  nameField,
  onDone,
  onAskAiAssist,
}: CrystallizeProps & {
  nameField: RefObject<HTMLInputElement | null>;
  onDone: () => void;
}): ReactElement {
  const fieldId = useId();
  const fromCard = useCrystallizeMutation();
  const certify = useCertifyMetricMutation();
  const publish = personal ? certify : fromCard;
  const units = useQuery(certifiedUnitsQueryOptions);

  const measures = payload.columns.filter((column) => column.role === "measure");
  const cells = useMemo(() => assertionOptions(payload), [payload]);
  const labels = useMemo(() => assertionLabels(payload, cells), [payload, cells]);
  const candidates = useMemo(() => liftOptions(payload), [payload]);
  const domains = useMemo(
    () => [...new Set((units.data ?? []).flatMap((unit) => unit.domain?.trim() || []))],
    [units.data],
  );

  const [title, setTitle] = useState(payload.title);
  const [domain, setDomain] = useState(
    () => units.data?.find((unit) => unit.id === payload.diff?.base.id)?.domain ?? "",
  );
  const [description, setDescription] = useState(payload.description ?? "");
  // The identifier is permanent once published, so the administrator types or accepts it.
  const [unitId, setUnitId] = useState("");
  const suggestedId = suggestUnitId(payload, personal?.id);
  const [version, setVersion] = useState("1");
  const [primary, setPrimary] = useState(payload.primary_measure ?? measures[0]?.key);
  const [checked, setChecked] = useState<CheckedValues>(
    (): CheckedValues => (cells[0] ? { 0: String(cells[0].expect) } : {}),
  );
  const [liftDrafts, setLiftDrafts] = useState<LiftParamDraft[]>([]);
  const [rejection, setRejection] = useState<{ messages: string[]; failed: FailedChecks }>();

  const lifts = useMemo(() => parseLiftParamDrafts(liftDrafts), [liftDrafts]);
  const validId = isUnitId(unitId);
  const blocker = publishBlocker({
    title,
    id: unitId,
    version,
    checked,
    lifts,
    published: units.data ?? [],
  });
  const canSubmit = cells.length > 0 && !blocker;
  const error = errorText(publish.error);

  const refusal = useRef<HTMLDivElement>(null);
  // Publishing is asked for at the bottom of the form, and refused at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以新的失败为时机
  useEffect(() => {
    refusal.current?.scrollIntoView({ block: "nearest" });
  }, [error, rejection]);
  // The form may take the place of the loading mark, after the dialog has settled its focus.
  useEffect(() => nameField.current?.focus(), [nameField]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || !lifts.ok || publish.isPending) return;
    setRejection(undefined);
    try {
      const fields = {
        id: unitId,
        title: title.trim(),
        ...(domain.trim() && { domain: domain.trim() }),
        ...(description.trim() && { description: description.trim() }),
        version: version.trim(),
        ...(lifts.value.length > 0 && { lift_params: lifts.value }),
        primary_measure: primary,
        assertions: checkedAssertions(payload, cells, checked),
        validation_clock: payload.clock,
      };
      const result = personal
        ? await certify.mutateAsync({
            ...fields,
            metric_id: personal.id,
            version_to_certify: personal.version,
          })
        : await fromCard.mutateAsync({ ...fields, run_id: payload.run_id });
      if (!result.ok) {
        const failed = failedChecks(cells, result.assertion_outcomes);
        const wrong = Object.entries(failed).map(
          ([at, { expected, found }]) => `「${labels[Number(at)]}」填的是 ${expected}，${found}`,
        );
        setRejection({
          messages: wrong.length ? wrong : result.diagnostics.map(({ message }) => message),
          failed,
        });
        return;
      }
      toastManager.add({ type: "success", title: `已发布官方指标「${result.title}」` });
      onDone();
    } catch {
      // The inline alert renders the failure.
    }
  }

  return (
    <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
      <DialogPanel>
        <SheetSection>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <DialogDescription>发布后，有权限的成员都能在指标字典里使用它。</DialogDescription>
            {onAskAiAssist ? (
              <Button
                className="-mx-3 md:-mx-2.5"
                onClick={onAskAiAssist}
                size="xs"
                type="button"
                variant="tertiary"
              >
                <SparklesIcon aria-hidden="true" />让 AI 起草
              </Button>
            ) : null}
          </div>
          {error || rejection ? (
            <Alert className="scroll-my-6" ref={refusal} variant="error">
              <AlertTitle>尚未发布</AlertTitle>
              <AlertDescription className="gap-1">
                {(error ? [error] : (rejection?.messages ?? [])).map((message) => (
                  <span key={message}>{message}</span>
                ))}
              </AlertDescription>
            </Alert>
          ) : null}
          {cells.length === 0 ? (
            <Alert variant="warning">
              <AlertTitle>这张卡片没有可以核对的数值，不能发布为官方指标。</AlertTitle>
            </Alert>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-3">
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
              <Input
                id={`${fieldId}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                ref={nameField}
                value={title}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-domain`}>业务域</FieldLabel>
              <Input
                id={`${fieldId}-domain`}
                maxLength={60}
                onChange={(event) => setDomain(event.target.value)}
                value={domain}
              />
            </Field>
          </div>
          {domains.length > 0 ? (
            <div className="-mx-3 -mt-1.5 flex flex-wrap items-center md:-mx-2.5">
              {domains.map((name) => (
                <Button
                  aria-pressed={domain === name}
                  key={name}
                  onClick={() => setDomain(name)}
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
              id={`${fieldId}-description`}
              maxLength={2000}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
              value={description}
            />
          </Field>
          {measures.length > 1 ? (
            <Select
              items={measures.map(({ key, title: label }) => ({ value: key, label }))}
              onValueChange={(next) => next && setPrimary(next)}
              value={primary}
            >
              <SelectTrigger label="主要数值">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {measures.map((measure) => (
                  <SelectItem key={measure.key} value={measure.key}>
                    {measure.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor={`${fieldId}-id`}>标识</FieldLabel>
              <Input
                aria-describedby={`${fieldId}-id-note`}
                aria-invalid={unitId !== "" && !validId ? true : undefined}
                autoComplete="off"
                id={`${fieldId}-id`}
                onChange={(event) => setUnitId(event.target.value.trim())}
                spellCheck={false}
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
          <div className="-mt-1.5 flex min-h-7 flex-wrap items-center gap-x-2">
            <Hint id={`${fieldId}-id-note`} role={unitId && !validId ? "alert" : undefined}>
              {unitId && !validId
                ? "标识只能由小写字母、数字和下划线组成，以字母开头，且不能是临时视图的标识。"
                : "标识发布后不能修改。"}
            </Hint>
            {validId ? null : (
              <Button
                className="-ml-3 md:-ml-2.5"
                onClick={() => setUnitId(suggestedId)}
                size="xs"
                type="button"
                variant="tertiary"
              >
                采用建议 {suggestedId}
              </Button>
            )}
          </div>
        </SheetSection>
        {cells.length > 0 ? (
          <CrystallizeChecks
            cells={cells}
            checked={checked}
            failed={rejection?.failed ?? NONE_FAILED}
            labels={labels}
            onChecked={setChecked}
          />
        ) : null}
        <CrystallizeParams
          candidates={candidates}
          drafts={liftDrafts}
          onDrafts={setLiftDrafts}
          stepTitle={(id) => payload.hybrid_unit.steps.find((step) => step.id === id)?.label ?? id}
        />
      </DialogPanel>
      <DialogFooter>
        {cells.length > 0 && blocker ? (
          <Hint className="max-sm:order-last sm:mr-auto" id={`${fieldId}-blocker`} role="status">
            {blocker}
          </Hint>
        ) : null}
        <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
        <Button
          aria-describedby={blocker ? `${fieldId}-blocker` : undefined}
          disabled={!canSubmit}
          loading={publish.isPending}
          type="submit"
          variant="primary"
        >
          发布
        </Button>
      </DialogFooter>
    </Form>
  );
}

const NONE_FAILED: FailedChecks = {};
