import type { CanonicalHybridUnit, Definition, DefinitionDiff } from "@pa/kernel/protocol";
import { type ReactNode, useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { changedSteps, keptNames } from "../compiler/recipe_yaml.ts";
import { DisclosureButton } from "./Disclosure.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { RecipeView } from "./RecipeView.tsx";
import type { OpenMetric } from "./YamlText.tsx";

/**
 * What a definition computes, in words, over the definition itself. A fact leads to the step that
 * decides it, which opens the definition there.
 */
export function DefinitionView({
  reading,
  recipe,
  title,
  compact,
  diff,
  onOpenMetric,
  copyText,
  children,
}: {
  reading: Definition;
  recipe: CanonicalHybridUnit;
  title?: string;
  compact?: boolean;
  /** How it departs from the definition it was made from: names that no longer fit, steps edited. */
  diff?: DefinitionDiff;
  onOpenMetric?: OpenMetric;
  copyText?: CardHost["copyText"];
  /** What else is said about the definition, between the words and its text. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ step: string }>();
  const id = useId();
  const view = { at, changed: diff && changedSteps(diff), onOpenMetric, copyText };
  return (
    <div className="space-y-3 text-xs">
      <ReadingView
        reading={reading}
        params={defaultsOf(recipe)}
        title={title}
        compact={compact}
        keptNames={diff && keptNames(diff)}
        onOpenMetric={onOpenMetric}
        onJumpStep={(step) => {
          setOpen(true);
          setAt({ step });
        }}
      />
      {children}
      <DisclosureButton
        open={open}
        panelId={id}
        onToggle={() => {
          setOpen(!open);
          setAt(undefined);
        }}
      >
        完整定义
      </DisclosureButton>
      {open && (
        <div id={id}>
          <RecipeView recipe={recipe} {...view} />
        </div>
      )}
    </div>
  );
}

const defaultsOf = (recipe: CanonicalHybridUnit) =>
  Object.fromEntries(
    (recipe.params ?? []).flatMap((p) => (p.default === undefined ? [] : [[p.name, p.default]])),
  );
