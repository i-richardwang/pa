import { ChevronDownIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactElement, useId, useRef, useState } from "react";
import {
  Badge,
  Button,
  CheckboxField,
  Field,
  FieldLabel,
  Hint,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
} from "#/ui/index";
import {
  LIFT_PARAM_TYPE_OPTIONS,
  type LiftParamDraft,
  type LiftParamScalarType,
} from "./crystallize";

const TYPE_LABELS = Object.fromEntries(
  LIFT_PARAM_TYPE_OPTIONS.map((option) => [option.value, option.label]),
) as Record<LiftParamScalarType, string>;

/** Turns values fixed in the calculation into parameters whoever uses the metric can change. */
export function CrystallizeParams({
  candidates,
  stepTitle,
  drafts,
  onDrafts,
}: {
  candidates: readonly LiftParamDraft[];
  stepTitle: (id: string) => string;
  drafts: readonly LiftParamDraft[];
  onDrafts: (drafts: LiftParamDraft[]) => void;
}): ReactElement {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const added = useRef(0);

  const remove = (key: string) => onDrafts(drafts.filter((draft) => draft.key !== key));
  const update = (key: string, patch: Partial<LiftParamDraft>) =>
    onDrafts(drafts.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  const byHand = drafts.filter((draft) => !candidates.some(({ key }) => key === draft.key));

  function add(): void {
    added.current += 1;
    onDrafts([
      ...drafts,
      {
        key: `lift-${added.current}`,
        name: "",
        type: "string",
        title: "",
        valueText: "",
        nodeIdsText: "",
      },
    ]);
  }

  return (
    <SheetSection>
      <Button
        aria-controls={panelId}
        aria-expanded={open}
        className="-ml-3 self-start md:-ml-2.5"
        onClick={() => setOpen(!open)}
        size="xs"
        type="button"
        variant="tertiary"
      >
        可调参数（可选）
        {drafts.length > 0 ? <Badge>{drafts.length}</Badge> : null}
        <ChevronDownIcon
          aria-hidden="true"
          className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </Button>
      {open ? (
        <div className="flex flex-col gap-3" id={panelId}>
          <Hint>选中的取值以后可以调整，不调整时仍按现在的值计算。</Hint>
          {candidates.map((candidate) => {
            const draft = drafts.find(({ key }) => key === candidate.key);
            return (
              <div className="flex flex-col gap-2.5" key={candidate.key}>
                <CheckboxField
                  checked={draft !== undefined}
                  className="text-xs"
                  label={
                    <>
                      {candidate.valueText}
                      <span className="ml-2 text-secondary">
                        {stepTitle(candidate.nodeIdsText)}
                      </span>
                    </>
                  }
                  onCheckedChange={(on) =>
                    on ? onDrafts([...drafts, candidate]) : remove(candidate.key)
                  }
                />
                {draft ? (
                  <div className="pl-6">
                    <ParamFields draft={draft} onChange={(patch) => update(draft.key, patch)} />
                  </div>
                ) : null}
              </div>
            );
          })}
          {byHand.map((draft) => (
            <div className="flex items-start gap-1" key={draft.key}>
              <ParamFields draft={draft} onChange={(patch) => update(draft.key, patch)} />
              <Button
                aria-label="移除参数"
                onClick={() => remove(draft.key)}
                size="icon"
                type="button"
                variant="tertiary"
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button
            className="-ml-3 self-start md:-ml-2.5"
            onClick={add}
            size="xs"
            type="button"
            variant="tertiary"
          >
            <PlusIcon aria-hidden="true" />
            添加参数
          </Button>
        </div>
      ) : null}
    </SheetSection>
  );
}

function ParamFields({
  draft,
  onChange,
}: {
  draft: LiftParamDraft;
  onChange: (patch: Partial<LiftParamDraft>) => void;
}): ReactElement {
  const id = useId();
  const text = (field: "title" | "name" | "valueText" | "nodeIdsText", label: string) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${field}`}>{label}</FieldLabel>
      <Input
        id={`${id}-${field}`}
        onChange={(event) => onChange({ [field]: event.target.value })}
        value={draft[field]}
      />
    </Field>
  );
  return (
    <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-6 sm:*:col-span-2 sm:*:nth-[n+4]:col-span-3">
      {text("title", "参数名称")}
      {text("name", "参数标识")}
      <Select
        items={LIFT_PARAM_TYPE_OPTIONS}
        onValueChange={(next) => {
          if (next && next in TYPE_LABELS) onChange({ type: next as LiftParamScalarType });
        }}
        value={draft.type}
      >
        <SelectTrigger label="类型">
          <SelectValue>{TYPE_LABELS[draft.type]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {LIFT_PARAM_TYPE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {text("valueText", "现在的取值")}
      {text("nodeIdsText", "只用于这些步骤（可选）")}
    </div>
  );
}
