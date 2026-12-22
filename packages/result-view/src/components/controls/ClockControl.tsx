import type { ClockSpec } from "@pa/kernel/protocol";
import { Calendar, Check } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import {
  anchorMonth,
  clockValue,
  lastClockPoint,
  parseClockText,
  TREND_MONTHS,
  trailingMonths,
  yearToDate,
} from "../../compiler/crystal_live.ts";
import { ControlPopup, field, menuItem, pillButton, primaryButton } from "../control_kit.tsx";
import type { EditControlProps } from "./control_props.ts";

export function ClockControl({ payload, host, edit }: EditControlProps) {
  const [open, setOpen] = useState(false);
  const anchor = anchorMonth(payload);
  const last = lastClockPoint(payload);
  const ranged = payload.clock.kind === "range" || payload.clock.kind === "series";
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  const pick = (clock: ClockSpec) => {
    setOpen(false);
    edit({ clock });
  };
  function toggle(next: boolean) {
    if (next) {
      const clock = payload.clock;
      setFrom(clock.kind === "range" ? clock.from : (last ?? ""));
      setTo(clock.kind === "range" ? clock.to : "");
      setHint(null);
    }
    setOpen(next);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseClockText(to.trim() ? `${from.trim()}..${to.trim()}` : from, payload.clock);
    if (parsed.ok) pick(parsed.value);
    else setHint(parsed.hint);
  }
  return (
    <ControlPopup
      icon={<Calendar />}
      label="观察时点"
      value={clockValue(payload)}
      popupLabel="选择观察时点"
      open={open}
      onOpenChange={toggle}
      disabled={host.busy}
    >
      <div className="flex flex-col gap-0.5">
        <button type="button" className={menuItem} onClick={() => pick({ kind: "latest" })}>
          最新一期
          {payload.clock.kind === "latest" && <Check className="size-3.5 text-positive" />}
        </button>
        {anchor && (
          <>
            <div className="flex gap-1 px-2 py-1">
              {TREND_MONTHS.map((months) => (
                <button
                  key={months}
                  type="button"
                  className={pillButton}
                  onClick={() => pick(trailingMonths(anchor, months))}
                >
                  近 {months} 月
                </button>
              ))}
            </div>
            <button type="button" className={menuItem} onClick={() => pick(yearToDate(anchor))}>
              今年以来
              <span className="text-2xs text-tertiary tabular-nums">
                {anchor.slice(0, 4)}-01 至 {anchor}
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
            <span className="text-2xs text-tertiary tabular-nums">{last}</span>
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
          <button type="submit" className={`${primaryButton} justify-self-end`}>
            应用时点
          </button>
        </form>
      </div>
    </ControlPopup>
  );
}
