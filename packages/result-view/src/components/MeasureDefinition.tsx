import {
  type CrystalBoxPayload,
  columnDefinition,
  dotted,
  measureTitle,
  type OutputColumn,
  TRUST_BADGE_LABEL,
} from "@pa/kernel/protocol";
import { Info } from "lucide-react";
import { createContext, useContext, type ReactNode, useId, useState } from "react";
import { CardPopup } from "./CardPopup.tsx";
import { iconTrigger, tag } from "./control_kit.tsx";
import type { CardHost } from "../card_host.ts";
import { DefinitionView } from "./DefinitionView.tsx";

import { DisclosureButton } from "./Disclosure.tsx";
import { argumentsOf, Entry, Facts } from "./ReadingView.tsx";
import { RecipeDiffView } from "./RecipeDiffView.tsx";

export const DefinitionHost = createContext<Pick<CardHost, "metricRecipe" | "copyText">>({});

/** One measure of a result. */
export interface MeasureEntry {
  payload: CrystalBoxPayload;
  column: OutputColumn;
}

/** The only measure of a result whose title names it already, so that no stage names it again. */
export function titledMeasure({ columns, title }: CrystalBoxPayload): OutputColumn | undefined {
  const [measure, ...others] = columns.filter((c) => c.role === "measure");
  return measure && !others.length && title.includes(measure.title) ? measure : undefined;
}

/** What one measure of a run means: the metric behind it, with the values this run gave it. */
export function MeasureDefinition({ payload, column }: MeasureEntry) {
  const [diffOpen, setDiffOpen] = useState(false);
  const diffId = useId();
  const { metricRecipe, copyText } = useContext(DefinitionHost);
  const found = columnDefinition(payload, column.key);
  if (!found) return null;
  const { reading, title, bound_args, status, diff } = found;
  const [measure] = reading.measures;
  // The title of a column is that of its measure, with what tells it apart from another.
  const origin = [title, measure?.title ?? title].filter((name) => !column.title.includes(name));
  const given = argumentsOf(bound_args);
  return (
    <div className="space-y-3 p-1.5 text-xs leading-5">
      <div>
        <h3 className="flex flex-wrap items-center gap-x-2 font-medium text-primary text-sm">
          {measureTitle(column)}
          {status !== "certified" && <span className={tag}>{TRUST_BADGE_LABEL[status]}</span>}
        </h3>
        {origin.length > 0 && <p className="text-secondary">{dotted(origin)}</p>}
      </div>
      <DefinitionView
        key={JSON.stringify([payload.run_id, column.key])}
        load={metricRecipe && ((signal) => metricRecipe(column.key, signal))}
        copyText={copyText}
        reading={reading}
        params={Object.fromEntries(
          Object.entries(bound_args).map(([name, { value }]) => [name, value]),
        )}
        title={measure?.title}
        diff={diff}
      >
        {given.length > 0 && (
          <Facts>
            <Entry term="本次参数">
              {given.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </Entry>
          </Facts>
        )}
        {diff && (
          <div className="space-y-2">
            <DisclosureButton
              open={diffOpen}
              panelId={diffId}
              onToggle={() => setDiffOpen(!diffOpen)}
            >
              与官方指标的差异
            </DisclosureButton>
            {diffOpen && (
              <div id={diffId}>
                <RecipeDiffView summaryOnly diff={diff} reading={reading} />
              </div>
            )}
          </div>
        )}
      </DefinitionView>
    </div>
  );
}

export const measureLabel = (column: OutputColumn) => `「${measureTitle(column)}」的口径`;

/** The name of a measure where a result shows it, which opens its definition. */
export function MeasureName({
  className = "",
  onPoint,
  children,
  ...entry
}: MeasureEntry & {
  className?: string;
  /** Told when the name comes under the pointer or takes focus, and when it no longer does. */
  onPoint?: (over: boolean) => void;
  /** What stands for the name; the title of the column if left out. */
  children?: ReactNode;
}) {
  return (
    <CardPopup
      // A definition is that of one run: another one starts closed.
      key={entry.payload.run_id}
      label={measureLabel(entry.column)}
      wide
      onPoint={onPoint}
      className={`cursor-pointer rounded-xs text-left underline decoration-dotted decoration-trans-25 underline-offset-4 hover:text-primary hover:decoration-current aria-expanded:text-primary pa-focus ${className}`}
      trigger={children ?? measureTitle(entry.column)}
    >
      <MeasureDefinition {...entry} />
    </CardPopup>
  );
}

/** The same, beside a name that already does something else. */
export function MeasureInfo(entry: MeasureEntry) {
  const label = measureLabel(entry.column);
  return (
    <CardPopup
      key={`${entry.payload.run_id} ${entry.column.key}`}
      label={label}
      title={label}
      wide
      className={iconTrigger}
      trigger={<Info />}
    >
      <MeasureDefinition {...entry} />
    </CardPopup>
  );
}
