import type {
  CanonicalHybridUnit,
  Definition,
  DefinitionDiff,
  TermContext,
} from "@pa/kernel/protocol";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { changedSteps, keptNames } from "../compiler/recipe_yaml.ts";
import { DisclosureButton } from "./Disclosure.tsx";
import { PanelError } from "./PanelError.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { RecipeView } from "./RecipeView.tsx";
import type { OpenMetric } from "./YamlText.tsx";

/** A recipe at hand, or the way to ask for it once a reader wants to see it. */
type RecipeSource = CanonicalHybridUnit | ((signal: AbortSignal) => Promise<CanonicalHybridUnit>);

/** Asks for the recipe when it comes on screen, and drops the request when it leaves. */
function AskedRecipe({
  ask,
  ...view
}: Omit<Parameters<typeof RecipeView>[0], "recipe"> & {
  ask: Extract<RecipeSource, (signal: AbortSignal) => unknown>;
}) {
  const [answer, setAnswer] = useState<{ recipe?: CanonicalHybridUnit; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开和重试时读取；宿主每次渲染都可能给出新的函数
  useEffect(() => {
    const request = new AbortController();
    setAnswer({});
    ask(request.signal).then(
      (recipe) => {
        if (!request.signal.aborted) setAnswer({ recipe });
      },
      (reason: unknown) => {
        if (request.signal.aborted) return;
        const told = reason instanceof Error && reason.message;
        setAnswer({ error: told || "无法读取完整定义，请重试。" });
      },
    );
    return () => request.abort();
  }, [attempt]);
  const { recipe, error } = answer;
  if (error) return <PanelError message={error} onRetry={() => setAttempt(attempt + 1)} />;
  if (!recipe)
    return (
      <p role="status" className="text-secondary">
        正在读取完整定义…
      </p>
    );
  return <RecipeView recipe={recipe} {...view} />;
}

/**
 * What a definition computes, in words, over the definition itself. A fact leads to the step that
 * decides it, which opens the definition there.
 */
export function DefinitionView({
  reading,
  recipe,
  params,
  title,
  compact,
  diff,
  onOpenMetric,
  copyText,
  children,
}: {
  reading: Definition;
  /** Left out where the surface cannot show it: the words then stand alone. */
  recipe?: RecipeSource;
  /** Values a run gave the parameters; without a run, a recipe at hand tells their defaults. */
  params?: TermContext["params"];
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
        params={params ?? defaultsOf(recipe)}
        title={title}
        compact={compact}
        keptNames={diff && keptNames(diff)}
        onOpenMetric={onOpenMetric}
        onJumpStep={
          recipe &&
          ((step) => {
            setOpen(true);
            setAt({ step });
          })
        }
      />
      {children}
      {recipe && (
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
      )}
      {recipe && open && (
        <div id={id}>
          {typeof recipe === "function" ? (
            <AskedRecipe ask={recipe} {...view} />
          ) : (
            <RecipeView recipe={recipe} {...view} />
          )}
        </div>
      )}
    </div>
  );
}

const defaultsOf = (recipe: RecipeSource | undefined): TermContext["params"] =>
  typeof recipe === "object"
    ? Object.fromEntries(
        (recipe.params ?? []).flatMap((p) =>
          p.default === undefined ? [] : [[p.name, p.default]],
        ),
      )
    : undefined;
