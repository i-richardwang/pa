import {
  metricSqlText,
  type CanonicalHybridUnit,
  type Definition,
  type DefinitionDiff,
  type DirectRead,
  type TermContext,
} from "@pa/kernel/protocol";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import type { CardHost, CardDefinition } from "../card_host.ts";
import { changedSteps, keptNames, toYaml } from "../compiler/recipe_yaml.ts";
import { PanelError } from "./PanelError.tsx";
import { Segmented } from "./control_kit.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { RecipeView } from "./RecipeView.tsx";
import { SqlView } from "./SqlView.tsx";
import { useRunPanel } from "./use_run_panel.ts";
import type { OpenMetric } from "./YamlText.tsx";

type Format = "SQL" | "YAML";
const preference = "pa.metric.definition.format";
const formats = [
  { value: "SQL", label: "SQL" },
  { value: "YAML", label: "YAML" },
] as const;
const preferred = (): Format => {
  try {
    return window.sessionStorage.getItem(preference) === "YAML" ? "YAML" : "SQL";
  } catch {
    return "SQL";
  }
};

type ViewProps = {
  diff?: DefinitionDiff;
  onOpenMetric?: OpenMetric;
  copyText?: CardHost["copyText"];
};

function CompleteDefinition({
  panelId,
  recipe,
  sql,
  at,
  clearJump,
  diff,
  onOpenMetric,
  copyText,
}: CardDefinition & ViewProps & { panelId: string; at?: { step: string }; clearJump(): void }) {
  const [mode, setMode] = useState<Format>(preferred);
  const tools = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Reveal the first lines along with the format switch, only for a direct disclosure.
    const bar = tools.current;
    if (document.activeElement?.getAttribute("aria-controls") === panelId)
      bar?.scrollIntoView?.({ block: "nearest" });
  }, [panelId]);
  const pick = (format: Format) => {
    clearJump();
    setMode(format);
    try {
      window.sessionStorage.setItem(preference, format);
    } catch {
      /* An embedded card may have no storage access. */
    }
  };
  const shown = mode === "SQL" ? sql : undefined;
  const view = { at, changed: diff && changedSteps(diff), onOpenMetric };
  return (
    <div className="min-w-0 rounded-xl bg-surface-secondary">
      <div
        ref={tools}
        className="flex scroll-mb-24 flex-wrap items-center justify-between gap-1 px-2 pt-2"
      >
        {sql ? (
          <Segmented label="定义格式" value={mode} options={formats} onChange={pick} />
        ) : (
          <span className="text-secondary">YAML</span>
        )}
        {copyText && (
          <CopyButton
            name={shown ? " SQL" : " YAML"}
            text={() => (shown ? metricSqlText(shown) : toYaml(recipe))}
            copyText={copyText}
          />
        )}
      </div>
      {shown?.context && (
        <p className="px-3 pt-1.5 text-pretty text-secondary text-2xs">{shown.context}</p>
      )}
      {shown ? <SqlView sql={shown} {...view} /> : <RecipeView recipe={recipe} {...view} />}
    </div>
  );
}

type DefinitionSource =
  | (CardDefinition & { load?: never })
  | { load?: (signal: AbortSignal) => Promise<CardDefinition>; recipe?: never; sql?: never };

export function DefinitionView({
  reading,
  recipe,
  sql,
  load,
  params,
  title,
  compact,
  summarized,
  shownRead,
  currentVersions,
  diff,
  onOpenMetric,
  copyText,
  children,
}: ViewProps &
  DefinitionSource & {
    reading: Definition;
    params?: TermContext["params"];
    title?: string;
    compact?: boolean;
    summarized?: boolean;
    shownRead?: DirectRead;
    currentVersions?: ReadonlyMap<string, string>;
    children?: ReactNode;
  }) {
  const [expanded, setExpanded] = useState(false);
  const [at, setAt] = useState<{ step: string }>();
  const id = useId();
  const panel = useRunPanel<CardDefinition>(id, "无法加载指标定义，请重试。");
  const open = load ? panel.open : expanded;
  const doc = load ? panel.data : recipe && { recipe, sql };
  const toggle = () => (load ? panel.toggle(load) : setExpanded(!expanded));
  const available = !!(load || recipe);
  return (
    <div className="space-y-3 text-xs">
      <ReadingView
        reading={reading}
        params={params ?? (recipe && defaultsOf(recipe))}
        title={title}
        compact={compact}
        summarized={summarized}
        shownRead={shownRead}
        currentVersions={currentVersions}
        keptNames={diff && keptNames(diff)}
        onOpenMetric={onOpenMetric}
        onJumpStep={
          available
            ? (step) => {
                if (!open) toggle();
                setAt({ step });
              }
            : undefined
        }
      />
      {children}
      {available && (
        <DisclosureButton
          open={open}
          panelId={id}
          onToggle={() => {
            toggle();
            setAt(undefined);
          }}
        >
          完整定义
        </DisclosureButton>
      )}
      {open && (
        <div id={id}>
          {load && panel.loading && (
            <p role="status" className="text-secondary">
              正在加载定义…
            </p>
          )}
          {load && panel.error && (
            <PanelError message={panel.error} onRetry={() => panel.retry(load)} />
          )}
          {doc && (
            <CompleteDefinition
              {...doc}
              panelId={id}
              at={at}
              clearJump={() => setAt(undefined)}
              diff={diff}
              copyText={copyText}
              onOpenMetric={onOpenMetric}
            />
          )}
        </div>
      )}
    </div>
  );
}
const defaultsOf = (recipe: CanonicalHybridUnit) =>
  Object.fromEntries(
    (recipe.params ?? []).flatMap((p) => (p.default === undefined ? [] : [[p.name, p.default]])),
  );
