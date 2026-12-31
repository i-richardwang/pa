import { type ClockSpec, periodText, spanText } from "@pa/kernel/protocol";
import { Check } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import {
  anchorMonth,
  lastClockPoint,
  parseClockText,
  TREND_MONTHS,
  trailingMonths,
  yearToDate,
} from "../../compiler/crystal_live.ts";
import { chipButton, field, menuItem, primaryButton } from "../control_kit.tsx";
import type { PanelProps } from "./control_props.ts";

export function ClockPanel({ payload, edit, close, navigation }: PanelProps) {
  const { clock } = payload;
  const anchor = anchorMonth(payload);
  const last = lastClockPoint(payload);
  const ranged = clock.kind === "range" || clock.kind === "series";
  const [from, setFrom] = useState(clock.kind === "range" ? clock.from : (last ?? ""));
  const [to, setTo] = useState(clock.kind === "range" ? clock.to : "");
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  const pick = (next: ClockSpec) => {
    close();
    edit({ clock: next });
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseClockText(to.trim() ? `${from.trim()}..${to.trim()}` : from, clock);
    if (parsed.ok) pick(parsed.value);
    else setHint(parsed.hint);
  }
  return (
    <div className="flex flex-col gap-0.5">
      {navigation}
      <button type="button" className={menuItem} onClick={() => pick({ kind: "latest" })}>
        最新一期
        {clock.kind === "latest" && <Check className="size-3.5 text-blue-base" />}
      </button>
      {anchor && (
        <>
          <div className="flex gap-1 px-2 py-1">
            {TREND_MONTHS.map((months) => (
              <button
                key={months}
                type="button"
                className={`${chipButton} text-primary`}
                onClick={() => pick(trailingMonths(anchor, months))}
              >
                近 {months} 月
              </button>
            ))}
          </div>
          <button type="button" className={menuItem} onClick={() => pick(yearToDate(anchor))}>
            今年以来
            <span className="text-2xs text-tertiary tabular-nums">
              {spanText(`${anchor.slice(0, 4)}-01`, anchor)}
            </span>
          </button>
        </>
      )}
      {ranged && last && (
        <button
          type="button"
          className={menuItem}
          onClick={() => pick({ kind: "point", at: last })}
        >
          切回单点
          <span className="text-2xs text-tertiary tabular-nums">{periodText(last)}</span>
        </button>
      )}
      <form
        className="mt-1 grid gap-1.5 border-trans-10 border-t px-2 pt-2 text-2xs text-secondary"
        onSubmit={submit}
      >
        <label className="grid gap-1">
          指定时点或起点
          <input
            className={field}
            placeholder="2026-06"
            aria-invalid={hint !== null}
            aria-describedby={hint ? hintId : undefined}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setHint(null);
            }}
          />
        </label>
        <label className="grid gap-1">
          终点（留空看单个时点）
          <input
            className={field}
            placeholder="2026-11"
            aria-invalid={hint !== null}
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setHint(null);
            }}
          />
        </label>
        {hint && (
          <span id={hintId} role="alert" className="text-negative">
            {hint}
          </span>
        )}
        <div className="pa-picker-footer flex justify-end">
          <button type="submit" className={primaryButton}>
            应用时点
          </button>
        </div>
      </form>
    </div>
  );
}
