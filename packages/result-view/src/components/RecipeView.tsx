import type { CanonicalHybridUnit } from "@pa/kernel/protocol";
import { CodeStep } from "./CodeStep.tsx";
import { recipeBlocks } from "../compiler/recipe_yaml.ts";
import { type OpenMetric, definitionBox, YamlLines } from "./YamlText.tsx";

/** A metric's whole definition, as the text it is kept in. */
export function RecipeView({
  recipe,
  at,
  changed,
  onOpenMetric,
}: {
  recipe: CanonicalHybridUnit;
  /** The step a reader is sent to: brought into view and lit for a moment. */
  at?: { step: string };
  /** Steps that differ from the recipe this one was made from. */
  changed?: ReadonlySet<string>;
  onOpenMetric?: OpenMetric;
}) {
  return (
    <pre data-recipe className={definitionBox}>
      {recipeBlocks(recipe).map(({ step, lines }) =>
        step ? (
          <CodeStep
            key={step.id}
            step={step.id}
            sent={at?.step === step.id ? at : undefined}
            marked={!!changed?.has(step.id)}
          >
            <YamlLines
              lines={lines}
              metric={
                step.op === "call" && step.version !== undefined
                  ? { id: step.unit_id, version: step.version }
                  : undefined
              }
              onOpenMetric={onOpenMetric}
            />
          </CodeStep>
        ) : (
          <YamlLines key={lines[0]?.text} lines={lines} />
        ),
      )}
    </pre>
  );
}
