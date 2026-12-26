import { cardCalls, type CrystalBoxPayload, type DefinitionDiff } from "@pa/kernel/protocol";
import { DefinitionView, LoadingMark, RecipeDiffView } from "@pa/result-view";
import type { MetricInspection } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import {
  type FormEvent,
  type ReactElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { copyText } from "#/lib/clipboard";
import { errorText, normalizeAppError } from "#/lib/errors";
import { useSettled } from "#/lib/use_settled";
import {
  certificationPlanQueryOptions,
  certifiedUnitsQueryOptions,
  inspectMetricQueryOptions,
  useCertifyMetricMutation,
  workspaceQueryOptions,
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
  MetaList,
  SheetSection,
  Textarea,
  toastManager,
} from "#/ui/index";
import { CertifyChecks } from "./CertifyChecks";
import { CheckList } from "./CheckList";
import { formatParamDefault } from "./catalog";
import {
  cardGroups,
  type CheckDraft,
  isUnitId,
  paramText,
  publishBlocker,
  readCheck,
  refusedChecks,
  type SubmittedCheck,
  suggestUnitId,
} from "./certify";
import { LoadFailure } from "./LoadFailure";

type CertifyProps = {
  /** The named metric being published, at the version being published. */
  personal: { id: string; version: string; title?: string };
  /** The card it is published from, which only offers its groups for a check to be about. */
  card?: CrystalBoxPayload;
  onAskAiAssist?: () => void;
};

/**
 * Publishes a named metric as an official one (administrators only). It is published exactly as it
 * computes now, so the definition comes first and only its name and evidence are up for entry.
 */
export function CertifyDialog({
  open,
  onOpenChange,
  onAskAiAssist,
  personal,
  card,
}: CertifyProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-2xl" initialFocus={heading}>
        <DialogHeader>
          <DialogTitle className="outline-none" ref={heading} tabIndex={-1}>
            发布为官方指标
          </DialogTitle>
          <DialogDescription>发布后，有权限的成员都能在指标字典里使用它。</DialogDescription>
        </DialogHeader>
        {open ? (
          <CertifyBody
            card={card}
            key={`${personal.id}@${personal.version}`}
            onAskAiAssist={
              onAskAiAssist
                ? () => {
                    onOpenChange(false);
                    onAskAiAssist();
                  }
                : undefined
            }
            onDone={() => onOpenChange(false)}
            personal={personal}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function CertifyBody(props: CertifyProps & { onDone: () => void }): ReactElement {
  const { id, version } = props.personal;
  const { data, error, refetch } = useQuery(inspectMetricQueryOptions(id, version));
  if (error)
    return (
      <DialogPanel>
        <LoadFailure error={error} retry={() => void refetch()} />
      </DialogPanel>
    );
  if (data) return <CertifyForm {...props} metric={data} />;
  return <LoadingMark className="pt-6 pb-16" />;
}

/** Stands in for the name being typed: what a metric is published as does not change its figures. */
const PREVIEW = { id: "certification_preview", version: "1", preview: true };
/** How long the form stands still before what it asks for is worked out again. */
const TYPING_MS = 300;
const isConflict = (error: unknown) => !!error && normalizeAppError(error).code === "CONFLICT";
const told = (diff: DefinitionDiff | undefined) =>
  diff && diff.equivalence !== "identical" ? diff : undefined;

function CertifyForm({
  personal,
  metric: { metric, reading, recipe, derived_from, diff: parentDiff, dimensions, fixed_dimensions },
  card,
  onDone,
  onAskAiAssist,
}: CertifyProps & { metric: MetricInspection; onDone: () => void }): ReactElement {
  const fieldId = useId();
  const publish = useCertifyMetricMutation();
  const units = useQuery(certifiedUnitsQueryOptions);
  const sources = useQuery(workspaceQueryOptions).data?.sources ?? NO_SOURCES;
  const domains = useMemo(
    () => [...new Set((units.data ?? []).flatMap((unit) => unit.domain?.trim() || []))],
    [units.data],
  );
  const { params } = metric;
  const bound = card && cardCalls(card)[0]?.bound_args;
  const diff = told(parentDiff);

  const [title, setTitle] = useState(personal.title ?? metric.title);
  const [typedDomain, setDomain] = useState<string>();
  const domain =
    typedDomain ??
    metric.domain ??
    units.data?.find((unit) => unit.id === derived_from?.id)?.domain ??
    "";
  const [description, setDescription] = useState(metric.description ?? "");
  // The identifier is permanent once published, so the administrator types or accepts it.
  const [unitId, setUnitId] = useState("");
  const suggestedId = suggestUnitId(personal.id, { derived_from, recipe });
  const [version, setVersion] = useState("1");
  const [drafts, setDrafts] = useState<readonly CheckDraft[]>([]);
  const [rejection, setRejection] = useState<string[]>();

  const subject = { metric_id: personal.id, version_to_certify: personal.version };
  // A metric with nothing to show on its own is computed the way the first check asks for it.
  const [lead, setLead] = useState<readonly SubmittedCheck[]>([]);
  const preview = useQuery(
    certificationPlanQueryOptions({ ...subject, ...PREVIEW, checks: [...lead] }),
  );
  const previewed = preview.data?.ok ? preview.data.change.evidence : undefined;
  const observed = previewed?.find(({ basis }) => basis === "snapshot")?.figure;

  const frame = useMemo(() => {
    const grouping = params.find(({ type }) => type === "dimensions");
    const fixed = fixed_dimensions?.length
      ? fixed_dimensions
      : !grouping && observed?.row_where
        ? Object.keys(observed.row_where).map(
            (key) =>
              dimensions.find((d) => d.key === key) ?? {
                key,
                title: key,
                scalar: "string" as const,
              },
          )
        : [];
    const fixedKeys = new Set(fixed.map(({ key }) => key));
    const selectable = grouping
      ? dimensions.filter(({ groupable, key }) => groupable && !fixedKeys.has(key))
      : [];
    const allDims = [...fixed, ...selectable];
    const allowedKeys = new Set(allDims.map(({ key }) => key));
    const groups = card
      ? cardGroups(card).filter(
          ({ row }) =>
            row.every(({ column }) => allowedKeys.has(column)) &&
            fixed.every(({ key }) => row.some(({ column }) => column === key)),
        )
      : [];
    const defaultGrouping = Array.isArray(grouping?.default)
      ? grouping.default
          .map(String)
          .filter((key) => !fixedKeys.has(key) && selectable.some((d) => d.key === key))
      : [];
    return {
      params,
      measures: reading.measures,
      dimensions: allDims,
      selectable,
      fixed: fixed.map(({ key }) => key),
      groups,
      grouping: defaultGrouping,
    };
  }, [card, params, reading, dimensions, fixed_dimensions, observed]);
  const checks = drafts.map((draft) => readCheck(draft, frame));
  const first = checks[0]?.ok ? checks[0].check : undefined;
  const leaning = lead.length > 0 || preview.data?.ok === false;
  const outdated = leaning && JSON.stringify(lead[0]) !== JSON.stringify(first);

  const validId = isUnitId(unitId);
  const unfinished = publishBlocker({
    title,
    id: unitId,
    version,
    checks,
    published: units.data ?? [],
  });
  // Exactly what publishing will ask for: the digest of its plan is of these very words and
  // figures, on the data they are shown for.
  const request = unfinished
    ? undefined
    : {
        ...subject,
        id: unitId,
        version: version.trim(),
        title: title.trim(),
        ...(domain.trim() && { domain: domain.trim() }),
        ...(description.trim() && { description: description.trim() }),
        checks: checks.flatMap((read) => (read.ok ? [read.check] : [])),
      };
  const settled = useSettled(request, TYPING_MS);
  const plan = useQuery(certificationPlanQueryOptions(settled));
  const planning = !!request && (!settled || plan.isFetching);
  const change = planning || !plan.data?.ok ? undefined : plan.data.change;
  const refusals = planning || !plan.data || plan.data.ok ? [] : plan.data.diagnostics;
  const taken = !planning && isConflict(plan.error) ? errorText(plan.error) : undefined;

  const evidence = change?.evidence ?? previewed;
  const snapshots = evidence?.filter(({ basis }) => basis === "snapshot") ?? [];
  const blocker =
    unfinished ??
    (planning
      ? "正在按最新数据核对"
      : change
        ? undefined
        : (taken ?? refusals[0]?.message ?? "留底数值还没有算出来"));
  const error = errorText(publish.error);
  // The state moved under what was confirmed, so what is on show now has to be confirmed anew.
  const renewed = isConflict(publish.error) && !!change;

  const refusal = useRef<HTMLDivElement>(null);
  // Publishing is asked for at the bottom of the form, and refused at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以新的失败为时机
  useEffect(() => {
    refusal.current?.scrollIntoView({ block: "nearest" });
  }, [error, rejection, renewed]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!request || !change || publish.isPending) return;
    setRejection(undefined);
    try {
      const result = await publish.mutateAsync({ ...request, expect_digest: change.digest });
      if (result.ok) {
        toastManager.add({ type: "success", title: `已发布官方指标「${result.title}」` });
        onDone();
        return;
      }
      setRejection(result.diagnostics.map(({ message }) => message));
    } catch {
      // The inline alert renders the failure.
    }
    // Whatever stood in the way, the figures on show are worked out again before another attempt.
    void preview.refetch();
    void plan.refetch();
  }

  return (
    <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
      <DialogPanel>
        {error || rejection ? (
          <SheetSection>
            <Alert className="scroll-my-6" ref={refusal} variant="error">
              <AlertTitle>尚未发布</AlertTitle>
              <AlertDescription className="gap-1">
                {(error ? [error] : (rejection ?? [])).map((message) => (
                  <span key={message}>{message}</span>
                ))}
                {renewed ? <span>已按最新状态重新计算，请确认下方的留底数值后再发布。</span> : null}
              </AlertDescription>
            </Alert>
          </SheetSection>
        ) : null}
        <SheetSection title="将发布的定义">
          <DefinitionView
            copyText={copyText}
            diff={diff}
            reading={reading}
            recipe={recipe}
            title={metric.title}
          >
            {diff ? <RecipeDiffView diff={diff} reading={reading} /> : null}
          </DefinitionView>
        </SheetSection>
        <SheetSection title="可调参数">
          {params.length > 0 ? (
            <MetaList
              items={params.map((param) => ({
                label: param.title,
                value: formatParamDefault(param, sources),
              }))}
            />
          ) : null}
          <Hint>
            {params.length > 0 ? "" : "这个指标没有可调参数。"}
            需要新增参数时，请先在探索中修订指标。
          </Hint>
        </SheetSection>
        <SheetSection
          action={
            onAskAiAssist ? (
              <Button
                className="-my-1 -mr-3 md:-mr-2.5"
                onClick={onAskAiAssist}
                size="xs"
                type="button"
                variant="tertiary"
              >
                <SparklesIcon aria-hidden="true" />让 AI 起草
              </Button>
            ) : null
          }
          title="发布设置"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
              <Input
                id={`${fieldId}-title`}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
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
          <div className="grid gap-3 sm:grid-cols-3">
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor={`${fieldId}-id`}>业务标识</FieldLabel>
              <Input
                aria-describedby={`${fieldId}-id-note`}
                aria-invalid={(unitId !== "" && !validId) || taken ? true : undefined}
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
            <Hint
              id={`${fieldId}-id-note`}
              role={(unitId && !validId) || taken ? "alert" : undefined}
            >
              {unitId && !validId
                ? "业务标识只能由小写字母、数字和下划线组成，以字母开头，且不能是临时编号。"
                : (taken ?? "业务标识发布后不能修改。")}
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
        <SheetSection title="留底数值">
          <Hint className="-mt-2">
            系统按你的权限范围计算最新结果，有可以显示的数值时存入认证记录，供以后核对数据是否变动。
          </Hint>
          {plan.error && !taken && !planning ? (
            <LoadFailure error={plan.error} retry={() => void plan.refetch()} />
          ) : snapshots.length > 0 ? (
            <CheckList evidence={snapshots} params={params} reading={reading} />
          ) : evidence ? (
            <Hint>最新结果为空或受最小样本量保护，这次只以外部核对为准。</Hint>
          ) : preview.isFetching ? (
            <LoadingMark className="py-4" />
          ) : preview.error ? (
            <LoadFailure error={preview.error} retry={() => void preview.refetch()} />
          ) : preview.data && !preview.data.ok ? (
            <Alert variant="warning">
              <AlertTitle>暂时算不出留底数值</AlertTitle>
              <AlertDescription className="gap-1">
                {preview.data.diagnostics.map(({ message }) => (
                  <span key={message}>{message}</span>
                ))}
                {preview.data.diagnostics.some(({ node_id }) => node_id === "checks") ? (
                  <span>先填写一项外部核对，再按它计算。</span>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {outdated && !change && !preview.isFetching && (first || lead.length > 0) ? (
            <Button
              className="-ml-3 self-start md:-ml-2.5"
              onClick={() => setLead(first ? [first] : [])}
              size="xs"
              type="button"
              variant="tertiary"
            >
              重新计算
            </Button>
          ) : null}
        </SheetSection>
        <CertifyChecks
          blank={{
            column: recipe.primary_measure ?? reading.measures[0]?.key ?? "",
            clock:
              card?.meta.clock_points.at(-1) ??
              (observed?.clock.kind === "point" ? observed.clock.at : ""),
            params: Object.fromEntries(
              params.map(({ name, default: usual }) => [
                name,
                paramText(bound?.[name]?.value ?? usual),
              ]),
            ),
            row: (frame.fixed.length > 0
              ? frame.fixed
              : Object.keys(observed?.row_where ?? {})
            ).map((column) => ({ column, value: "" })),
            value: "",
          }}
          drafts={drafts}
          frame={frame}
          onDrafts={setDrafts}
          refused={refusedChecks(refusals)}
        />
      </DialogPanel>
      <DialogFooter>
        {blocker ? (
          <Hint className="max-sm:order-last sm:mr-auto" id={`${fieldId}-blocker`} role="status">
            {blocker}
          </Hint>
        ) : null}
        <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
        <Button
          aria-describedby={blocker ? `${fieldId}-blocker` : undefined}
          disabled={!!blocker}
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

const NO_SOURCES: never[] = [];
