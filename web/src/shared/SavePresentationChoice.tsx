import { type CrystalBoxPayload, PRESENTATION_ERROR_CODES } from "@pa/kernel/protocol";
import {
  planSavePresentation,
  type NonEmptySaveOptions,
  type SaveOption,
  type SavePlan,
  type SaveSource,
} from "@pa/result-view";
import { useMemo, useRef, useState, type ReactElement } from "react";
import { normalizeAppError } from "#/lib/errors";
import { type PinForm, saveArtifactInput, saveTargetForPins } from "./saved_view";
import { ChoiceCards, Hint } from "#/ui/index";

const PRESENTATION_CODES: ReadonlySet<string> = new Set(PRESENTATION_ERROR_CODES);

export function isPresentationConflict(error: unknown): boolean {
  if (!error) return false;
  const normalized = normalizeAppError(error);
  if (PRESENTATION_CODES.has(normalized.code)) return true;
  if (normalized.code === "VALIDATION_ERROR" || normalized.code === "KERNEL_DIAGNOSTICS") {
    return Boolean(
      normalized.diagnostics?.some(
        (d) => d.node_id === "presentation" || PRESENTATION_CODES.has(d.code),
      ),
    );
  }
  return false;
}

const RUNTIME_CONFLICT_OPTIONS: NonEmptySaveOptions = [
  {
    id: "auto",
    label: "自动适配",
    description: "系统会根据数据选择合适的展示方式。",
    presentation: { default_view: "auto" },
  },
  {
    id: "table",
    label: "表格",
    description: "用表格保留全部数据。",
    presentation: { default_view: "table" },
  },
];

export function planWithConflictRecovery(plan: SavePlan, conflict: boolean): SavePlan {
  if (!conflict) return plan;
  return {
    kind: "choose",
    reason: "按所选方式更新后，数据无法用当前图表展示。请选择自动适配或表格，再次保存。",
    options: RUNTIME_CONFLICT_OPTIONS,
  };
}

type Failure = { strategy: string; conflict: boolean; error: unknown };

// A late rejection belongs to the submitted target and update policy. Renaming
// the view does not invalidate the user's choice of a replacement chart.
export function useSavePresentation(
  payload: CrystalBoxPayload,
  source: SaveSource,
  pins: PinForm,
  strategy: string,
  options?: { dropComparison?: boolean },
) {
  const inFlight = useRef(false);
  const [choice, setChoice] = useState<string>();
  const [failure, setFailure] = useState<Failure>();
  const current = failure?.strategy === strategy ? failure : undefined;
  const base = useMemo(
    () => planSavePresentation(source, saveTargetForPins(payload, pins)),
    [source, payload, pins],
  );
  const plan = planWithConflictRecovery(base, !!current?.conflict);
  const selected =
    plan.kind === "choose"
      ? (plan.options.find((opt) => opt.id === choice) ?? plan.options[0])
      : undefined;
  const presentation = plan.kind === "replace" ? plan.presentation : selected?.presentation;

  async function submit(
    save: (artifact: ReturnType<typeof saveArtifactInput>) => Promise<void>,
    onFailure?: () => void,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await save(saveArtifactInput(payload.run_id, pins, presentation, options));
    } catch (error) {
      const conflict = isPresentationConflict(error);
      setFailure({ strategy, conflict, error });
      if (!conflict) onFailure?.();
    } finally {
      inFlight.current = false;
    }
  }

  return {
    submit,
    error: current && !current.conflict ? current.error : undefined,
    editMetadata: () => {
      if (!current?.conflict) setFailure(undefined);
    },
    changeTarget: () => {
      setFailure(undefined);
      setChoice(undefined);
    },
    options:
      plan.kind === "choose" && selected ? (
        <SavePresentationChoice plan={plan} selectedOption={selected} onChange={setChoice} />
      ) : null,
  };
}

function SavePresentationChoice({
  plan,
  selectedOption,
  onChange,
}: {
  plan: Extract<SavePlan, { kind: "choose" }>;
  selectedOption: SaveOption;
  onChange: (id: string) => void;
}): ReactElement {
  return (
    <div className="grid gap-1.5" data-slot="save-presentation-choice">
      {plan.options.length > 1 ? (
        <ChoiceCards
          label="保存后展示"
          onChange={onChange}
          options={plan.options.map((opt) => ({ value: opt.id, label: opt.label }))}
          value={selectedOption.id}
        />
      ) : null}
      <Hint className="leading-5" aria-live="polite">
        {plan.reason}
        {selectedOption.description}
      </Hint>
    </div>
  );
}
