import type { ClockSpec, CrystalBoxPayload } from "@pa/kernel/protocol";
import { CardPopup, clockValue, lastClockPoint, trailingMonths } from "@pa/result-view";
import { Calendar, ArrowDownUp, Info } from "lucide-react";
import { useState } from "react";
import type { CardEdit } from "./crystal_actions.ts";

type Props = { payload: CrystalBoxPayload; busy: boolean; rerun: (edit: CardEdit) => void };
const trigger =
  "inline-flex cursor-pointer items-center gap-1 rounded-full border border-trans-10 px-2 py-0.5 text-2xs text-secondary hover:bg-trans-5 disabled:opacity-50 pa-focus";
const option = "rounded-md px-2 py-1.5 text-left text-xs hover:bg-trans-5 cursor-pointer pa-focus";
const field =
  "w-full min-w-0 rounded-md border border-trans-10 bg-surface-primary px-2 py-1.5 text-xs pa-focus";

function ClockMenu({ payload, busy, rerun }: Props) {
  const [open, setOpen] = useState(false);
  const last = lastClockPoint(payload);
  const anchor = last?.match(/^\d{4}-(?:0[1-9]|1[0-2])/)?.[0];
  const [from, setFrom] = useState(
    payload.clock.kind === "range" ? payload.clock.from.slice(0, 7) : (anchor ?? ""),
  );
  const [to, setTo] = useState(payload.clock.kind === "range" ? payload.clock.to.slice(0, 7) : "");
  function pick(clock: ClockSpec) {
    setOpen(false);
    rerun({ clock });
  }
  return (
    <CardPopup
      open={open && !busy}
      onOpenChange={setOpen}
      disabled={busy}
      className={trigger}
      label="选择观察时点"
      trigger={
        <>
          <Calendar className="size-3" />
          观察时点 {clockValue(payload)}
        </>
      }
    >
      <div className="flex flex-col gap-0.5">
        <button className={option} type="button" onClick={() => pick({ kind: "latest" })}>
          最新一期
        </button>
        {anchor && (
          <>
            <div className="flex">
              {[3, 6, 12].map((n) => (
                <button
                  className={option}
                  key={n}
                  type="button"
                  onClick={() => pick(trailingMonths(anchor, n))}
                >
                  近 {n} 月
                </button>
              ))}
            </div>
            <button
              className={option}
              type="button"
              onClick={() =>
                pick({
                  kind: "range",
                  from: `${anchor.slice(0, 4)}-01`,
                  to: anchor,
                  grain: "month",
                })
              }
            >
              今年以来
            </button>
          </>
        )}
        <div className="mt-1 grid gap-2 border-trans-10 border-t pt-2 text-2xs text-secondary">
          <label>
            指定月份或起始月
            <input
              className={field}
              type="month"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            结束月（留空看单月）
            <input
              className={field}
              type="month"
              min={from}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          {to && from > to && <span role="alert">结束月不能早于起始月</span>}
          <button
            className={`${option} bg-surface-secondary text-center disabled:opacity-50`}
            type="button"
            disabled={!from || (!!to && from > to)}
            onClick={() =>
              pick(to ? { kind: "range", from, to, grain: "month" } : { kind: "point", at: from })
            }
          >
            应用时点
          </button>
        </div>
      </div>
    </CardPopup>
  );
}

function SortMenu({ payload, busy, rerun }: Props) {
  const [open, setOpen] = useState(false);
  const sort = payload.view_spec?.sort?.[0];
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  const [key, setKey] = useState(sort?.column ?? payload.primary_measure ?? measures[0]?.key);
  const [desc, setDesc] = useState(sort?.direction !== "asc");
  const [limit, setLimit] = useState(payload.view_spec?.limit?.toString() ?? "");
  if (!measures.length) return null;
  function apply(sort: string[], limit: number | null) {
    setOpen(false);
    rerun({ sort, limit });
  }
  return (
    <CardPopup
      open={open && !busy}
      onOpenChange={setOpen}
      className={trigger}
      disabled={busy}
      label="排序与条数"
      trigger={
        <>
          <ArrowDownUp className="size-3" />
          排序{payload.view_spec?.limit ? ` · 前 ${payload.view_spec.limit} 项` : ""}
        </>
      }
    >
      <form
        className="grid gap-2 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          apply([(desc ? "-" : "+") + key], limit ? Number(limit) : null);
        }}
      >
        <select
          className={field}
          aria-label="排序列"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        >
          {payload.columns
            .filter((c) => c.role !== "clock")
            .map((c) => (
              <option key={c.key} value={c.key}>
                {c.title}
              </option>
            ))}
        </select>
        <select
          className={field}
          aria-label="顺序"
          value={desc ? "desc" : "asc"}
          onChange={(e) => setDesc(e.target.value === "desc")}
        >
          <option value="desc">降序</option>
          <option value="asc">升序</option>
        </select>
        <input
          className={field}
          aria-label="前 N 项"
          placeholder="前 N 项（留空看全部）"
          type="number"
          min={1}
          max={200}
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
        />
        <div className="flex justify-between">
          <button type="button" className={option} onClick={() => apply([], null)}>
            清除排序与限制
          </button>
          <button className={option} type="submit">
            应用排序
          </button>
        </div>
      </form>
    </CardPopup>
  );
}

export function WidgetControls(props: Props) {
  const { busy, payload, rerun } = props;
  return (
    <>
      <ClockMenu {...props} />
      {(["yoy", "mom"] as const).map((kind) => {
        const active = payload.comparison?.kind === kind;
        return (
          <button
            type="button"
            key={kind}
            className={`${trigger} aria-pressed:bg-blue-weaker aria-pressed:text-blue-strong`}
            disabled={busy}
            aria-pressed={active}
            onClick={() => rerun({ compare_to: active ? undefined : kind })}
          >
            {kind === "yoy" ? "同比" : "环比"}
          </button>
        );
      })}
      <SortMenu {...props} />
      {payload.can_drilldown && (
        <span
          role="img"
          aria-label="实名明细需在 PA Web 控制台查看"
          title="实名明细需在 PA Web 控制台查看"
        >
          <Info className="size-3.5 text-secondary" />
        </span>
      )}
    </>
  );
}
