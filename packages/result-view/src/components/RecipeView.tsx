import type { CanonicalHybridStep, CanonicalHybridUnit } from "@pa/kernel/protocol";
import { type ReactNode, useEffect, useRef } from "react";
import type { CardHost } from "../card_host.ts";
import { paramLines, type SignedLine, stepLabel, stepLines } from "../compiler/recipe_lines.ts";
import { tag } from "./control_kit.tsx";
import { CopyButton } from "./CopyButton.tsx";

export type OpenMetric = (ref: { id: string; version: string; title?: string }) => void;

const SIDE = {
  "+": { side: "after", surface: "bg-positive/10", sign: "text-positive" },
  "−": { side: "before", surface: "bg-negative-surface", sign: "text-negative" },
} as const;

/** One side of a change; the sign says which one to readers who see no color. */
export const Sign = ({ sign }: { sign: "+" | "−" }) => (
  <span className={`w-2 shrink-0 ${SIDE[sign].sign}`}>{sign}</span>
);

/** Lines of a recipe, indented by depth; two sides of a change carry their sign in the margin. */
export function RecipeLines({
  lines,
  onOpenUnit,
}: {
  lines: readonly SignedLine[];
  /** Follows the `unit_id` a call stands under. */
  onOpenUnit?: () => void;
}) {
  const compared = lines.some(({ sign }) => sign);
  return lines.map(({ depth, name, value, note, sign }, i) => (
    <p
      // biome-ignore lint/suspicious/noArrayIndexKey: 行序就是配方里的次序，名称与取值都可能重复
      key={i}
      data-side={sign && SIDE[sign].side}
      className={`flex items-baseline gap-x-2 font-mono ${compared ? "px-1.5" : ""} ${sign ? `rounded-xs ${SIDE[sign].surface}` : ""}`}
    >
      {sign ? <Sign sign={sign} /> : compared && <span className="w-2 shrink-0" />}
      {depth > 0 && <span className="shrink-0" style={{ width: `${depth - 0.5}rem` }} />}
      {name !== undefined && <span className="shrink-0 text-secondary">{name}:</span>}
      {onOpenUnit && depth === 0 && name === "unit_id" ? (
        <button
          type="button"
          className="min-w-0 cursor-pointer break-all rounded-xs text-left text-interactive-strong underline-offset-4 hover:underline pa-focus"
          onClick={onOpenUnit}
        >
          {value}
        </button>
      ) : (
        <span className="min-w-0 whitespace-pre-wrap break-words text-primary">
          {value}
          {note && (
            <span className={`font-sans text-secondary ${value === undefined ? "" : "ml-2"}`}>
              {note}
            </span>
          )}
        </span>
      )}
    </p>
  ));
}

/** A step's operator and the author's own word on it. */
export function StepTitle({
  step,
  id,
  children,
}: {
  step?: CanonicalHybridStep;
  id: string;
  children?: ReactNode;
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-primary">
      {step && <span className="font-medium">{stepLabel(step)}</span>}
      <span className="min-w-0 break-all font-mono text-secondary">{id}</span>
      {step?.label && <span className="min-w-0 text-secondary">{step.label}</span>}
      {children}
    </p>
  );
}

function Step({
  step,
  index,
  highlighted,
  marked,
  onOpenMetric,
}: {
  step: CanonicalHybridStep;
  index: number;
  highlighted: boolean;
  marked: boolean;
  onOpenMetric?: OpenMetric;
}) {
  const root = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!highlighted) return;
    root.current?.scrollIntoView({ block: "nearest" });
    root.current?.focus({ preventScroll: true });
  }, [highlighted]);
  const call = step.op === "call" ? step : undefined;
  const version = call?.version;
  return (
    <li
      ref={root}
      tabIndex={-1}
      data-step={step.id}
      data-highlighted={highlighted || undefined}
      className="flex gap-x-3 rounded-md px-2 py-1.5 outline-none transition-colors duration-500 data-highlighted:bg-highlight-surface data-highlighted:duration-0"
    >
      <span aria-hidden="true" className="w-4 shrink-0 text-right text-tertiary tabular-nums">
        {index}
      </span>
      <div className="min-w-0 flex-1">
        <StepTitle step={step} id={step.id}>
          {marked && <span className={tag}>有改动</span>}
        </StepTitle>
        <RecipeLines
          lines={stepLines(step)}
          onOpenUnit={
            call && version !== undefined && onOpenMetric
              ? () => onOpenMetric({ id: call.unit_id, version })
              : undefined
          }
        />
      </div>
    </li>
  );
}

/** A unit's recipe as it is computed, laid out step by step. */
export function RecipeView({
  recipe,
  highlightStepId,
  highlightSteps,
  onOpenMetric,
  copyText,
  traceIdentity,
}: {
  recipe: CanonicalHybridUnit;
  /** The step a reader was sent to: it is brought into view and lit for as long as it is named. */
  highlightStepId?: string;
  /** Steps that differ from the recipe this one was made from. */
  highlightSteps?: ReadonlySet<string>;
  onOpenMetric?: OpenMetric;
  copyText?: CardHost["copyText"];
  /** What a maintainer needs to find the run again, as name and value. */
  traceIdentity?: readonly (readonly [string, string])[];
}) {
  const heading = "px-2 font-medium text-primary";
  return (
    <div className="space-y-2">
      <div className="space-y-2 rounded-lg bg-surface-secondary px-1 py-2 text-2xs leading-5">
        {recipe.params.length > 0 && (
          <section aria-label="参数">
            <p className={heading}>参数</p>
            <div className="pr-2 pl-9">
              <RecipeLines lines={recipe.params.flatMap(paramLines)} />
            </div>
          </section>
        )}
        <ol aria-label="计算步骤">
          {recipe.steps.map((step, i) => (
            <Step
              key={step.id}
              step={step}
              index={i + 1}
              highlighted={step.id === highlightStepId}
              marked={!!highlightSteps?.has(step.id)}
              onOpenMetric={onOpenMetric}
            />
          ))}
        </ol>
        <p className="flex items-baseline gap-x-2 px-2">
          <span className="font-medium text-primary">输出</span>
          <span className="font-mono text-secondary">{recipe.output}</span>
        </p>
      </div>
      {copyText && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <CopyButton
            name="配方"
            text={() => JSON.stringify(recipe, null, 2)}
            copyText={copyText}
          />
          {traceIdentity && (
            <CopyButton
              name="排查标识"
              text={() => traceIdentity.map((pair) => pair.join(" ")).join("\n")}
              copyText={copyText}
            />
          )}
        </div>
      )}
    </div>
  );
}
