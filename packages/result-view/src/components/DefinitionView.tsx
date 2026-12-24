import type {
  CanonicalHybridUnit,
  Definition,
  DefinitionDiff,
  MetricChange,
  RunFacts,
} from "@pa/kernel/protocol";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { changedSteps, keptInCalls, keptNames } from "../compiler/recipe_lines.ts";
import { DisclosureButton } from "./Disclosure.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { type OpenMetric, RecipeView } from "./RecipeView.tsx";

const LIT_MS = 2000;

/**
 * A definition in full: what it computes in words, over the recipe that computes it. A fact leads
 * to the step that decides it, which opens the recipe and lights the step for a moment.
 */
export function DefinitionView({
  reading,
  recipe,
  runFacts,
  title,
  compact,
  diff,
  calls,
  onOpenMetric,
  copyText,
  traceIdentity,
  children,
}: {
  reading: Definition;
  recipe: CanonicalHybridUnit;
  runFacts?: RunFacts;
  title?: string;
  compact?: boolean;
  /** How it departs from the definition it was made from: names that no longer fit, steps edited. */
  diff?: DefinitionDiff;
  /** The same for the metrics it calls, where it is a view that only sets them side by side. */
  calls?: readonly MetricChange[];
  onOpenMetric?: OpenMetric;
  copyText?: CardHost["copyText"];
  traceIdentity?: readonly (readonly [string, string])[];
  /** What else is said about the definition, between the words and the recipe. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState<{ step: string } | null>(null);
  const id = useId();
  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);
  const defaults = recipe.params.flatMap((p) =>
    p.default === undefined ? [] : [[p.name, p.default] as const],
  );
  return (
    <div className="space-y-3">
      <ReadingView
        reading={reading}
        runFacts={runFacts}
        params={Object.fromEntries(defaults)}
        title={title}
        compact={compact}
        keptNames={diff ? keptNames(diff) : keptInCalls(calls ?? [])}
        onOpenMetric={onOpenMetric}
        onJumpStep={(step) => {
          setOpen(true);
          setLit({ step });
        }}
      />
      {children}
      <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
        计算定义
      </DisclosureButton>
      {open && (
        <div id={id}>
          <RecipeView
            recipe={recipe}
            highlightStepId={lit?.step}
            highlightSteps={diff && changedSteps(diff)}
            onOpenMetric={onOpenMetric}
            copyText={copyText}
            traceIdentity={traceIdentity}
          />
        </div>
      )}
    </div>
  );
}
