import { PRESENTATION_ERROR_CODES, type ViewPresentation } from "@pa/kernel/protocol";
import type { NonEmptySaveOptions, SaveOption, SavePlan } from "@pa/result-view";
import type { ReactElement } from "react";
import { normalizeAppError } from "#/lib/errors";
import { ChoiceLine } from "#/shared/Choice";
import { Hint } from "#/ui/index";

const PRESENTATION_CODES: ReadonlySet<string> = new Set(PRESENTATION_ERROR_CODES);

/**
 * True when a save rejection came from target-run presentation incompatibility (S5).
 * Consumes the real production error normalization chain (`serializeBusinessError -> normalizeAppError`),
 * recognizing `VALIDATION_ERROR` / `KERNEL_DIAGNOSTICS` carrying a `node_id: "presentation"` or
 * presentation error code diagnostic.
 */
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
    description: "清除冲突的图表设置，由目标运行自动决定展示方式",
    presentation: { default_view: "auto" },
  },
  {
    id: "table",
    label: "表格",
    description: "以完整数据表保存",
    presentation: { default_view: "table" },
  },
];

/**
 * When a server `prepareSave` rejects the submitted presentation on real target data (e.g. a live
 * 2D matrix exceeding 24 columns or turning nested in the latest month), offers guaranteed-safe
 * explicit recovery choices (`auto` / `table`) without silently downgrading the submission (S5).
 */
export function planWithConflictRecovery(plan: SavePlan, conflict: boolean): SavePlan {
  if (!conflict) return plan;
  return {
    kind: "choose",
    reason: "目标运行下的实际数据与所选图表形态不兼容，可改选以下方式重新保存。",
    options: RUNTIME_CONFLICT_OPTIONS,
  };
}

/** Resolves the single authoritative option and final `ViewPresentation` from one `SavePlan`. */
export function resolveSaveSelection(
  plan: SavePlan,
  choiceId: string,
): {
  selectedOption?: SaveOption;
  presentation?: ViewPresentation;
} {
  if (plan.kind === "inherit") return { presentation: undefined };
  if (plan.kind === "replace") return { presentation: plan.presentation };
  const selectedOption = plan.options.find((opt) => opt.id === choiceId) ?? plan.options[0];
  return { selectedOption, presentation: selectedOption.presentation };
}

/** Shared single-sided / target-rebind choice block used by both Save View and Pin to Board (S1). */
export function SavePresentationChoice({
  plan,
  selectedOption,
  onChange,
}: {
  plan: SavePlan;
  selectedOption?: SaveOption;
  onChange: (id: string) => void;
}): ReactElement | null {
  if (plan.kind !== "choose") return null;
  return (
    <div className="grid gap-1.5" data-slot="save-presentation-choice">
      {plan.options.length > 1 ? (
        <ChoiceLine
          label="保存后展示"
          onChange={onChange}
          options={plan.options.map((opt) => ({ value: opt.id, label: opt.label }))}
          value={selectedOption?.id ?? plan.options[0].id}
        />
      ) : null}
      <Hint className="leading-5">
        {plan.reason}
        {selectedOption?.description ? selectedOption.description : null}
      </Hint>
    </div>
  );
}
