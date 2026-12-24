import type { CanonicalHybridUnit } from "@pa/kernel/protocol";
import { useEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { recipeBlocks, type YamlBlock } from "../compiler/recipe_yaml.ts";
import { tag } from "./control_kit.tsx";
import { CopyDefinition, type OpenMetric, yamlBox, YamlLines } from "./YamlText.tsx";

const LIT_MS = 2000;

function Step({
  step,
  lines,
  sent,
  marked,
  onOpenMetric,
}: Required<YamlBlock> & {
  /** Set, each time anew, when a reader is sent to this step. */
  sent?: object;
  marked: boolean;
  onOpenMetric?: OpenMetric;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [lit, setLit] = useState(false);
  useEffect(() => {
    if (!sent) return;
    root.current?.scrollIntoView({ block: "nearest" });
    root.current?.focus({ preventScroll: true });
    setLit(true);
    const timer = setTimeout(() => setLit(false), LIT_MS);
    return () => {
      clearTimeout(timer);
      setLit(false);
    };
  }, [sent]);
  return (
    <span
      ref={root}
      tabIndex={-1}
      data-step={step.id}
      data-highlighted={lit || undefined}
      className="relative -mx-1.5 block rounded-sm px-1.5 outline-none transition-colors duration-500 data-highlighted:bg-highlight-surface data-highlighted:duration-0"
    >
      {marked && (
        <span className={`absolute top-px right-1.5 select-none font-sans ${tag}`}>有改动</span>
      )}
      <YamlLines
        lines={lines}
        metric={
          step.op === "call" && step.version !== undefined
            ? { id: step.unit_id, version: step.version }
            : undefined
        }
        onOpenMetric={onOpenMetric}
      />
    </span>
  );
}

/** A metric's whole definition, as the text it is kept in. */
export function RecipeView({
  recipe,
  at,
  changed,
  onOpenMetric,
  copyText,
}: {
  recipe: CanonicalHybridUnit;
  /** The step a reader is sent to: brought into view and lit for a moment. */
  at?: { step: string };
  /** Steps that differ from the recipe this one was made from. */
  changed?: ReadonlySet<string>;
  onOpenMetric?: OpenMetric;
  copyText?: CardHost["copyText"];
}) {
  return (
    <div className="space-y-2">
      <pre data-recipe className={yamlBox}>
        {recipeBlocks(recipe).map(({ step, lines }) =>
          step ? (
            <Step
              key={step.id}
              step={step}
              lines={lines}
              sent={at?.step === step.id ? at : undefined}
              marked={!!changed?.has(step.id)}
              onOpenMetric={onOpenMetric}
            />
          ) : (
            <YamlLines key={lines[0]?.text} lines={lines} />
          ),
        )}
      </pre>
      <CopyDefinition value={recipe} copyText={copyText} />
    </div>
  );
}
