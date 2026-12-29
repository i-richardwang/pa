import {
  analyzeResult,
  isPercent,
  type OrderSpec,
  type CrystalBoxPayload,
  MAX_RESULT_ROWS,
  queryOrderSummary,
} from "@pa/kernel/protocol";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { columnTitle, parseLimit } from "../../view_edit.ts";
import {
  field,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
  Segmented,
} from "../control_kit.tsx";
import type { ControlProps, PanelProps } from "./control_props.ts";

const LIMIT_RANGE = `1–${MAX_RESULT_ROWS}`;

export function sortSummary({ payload, host }: ControlProps): string | undefined {
  return queryOrderSummary(payload.view_spec, (key) =>
    columnTitle(key, host.dimensions, payload.columns),
  );
}

/**
 * Whether the view can say how many rows it keeps. Over several clocks a row limit cuts through the
 * groups, so it can be lifted but not set.
 */
export const limitable = (payload: CrystalBoxPayload): boolean =>
  payload.view_spec.limit !== undefined || analyzeResult(payload).clockCount <= 1;

export function SortPanel({ payload, host, edit, navigation, close, hasTableSort }: PanelProps) {
  const view = payload.view_spec;
  const [sort, ...then] = view.sort ?? [];
  const [column, setColumn] = useState(sort?.column ?? "");
  const [direction, setDirection] = useState<"asc" | "desc">(sort?.direction ?? "desc");
  const [value, setValue] = useState<NonNullable<OrderSpec["value"]>>(sort?.value ?? "current");
  const measure = payload.columns.find(
    (c) => c.key === column && c.role === "measure" && c.scalar === "number",
  );
  const [limit, setLimit] = useState(view.limit?.toString() ?? "");
  const parsed = parseLimit(limit);
  const hintId = useId();
  const title = (key: string) => columnTitle(key, host.dimensions, payload.columns);
  const columns = payload.columns.filter((c) => c.role !== "clock");
  const apply = (next: { sort: NonNullable<typeof view.sort>; limit: number | null }) => {
    close();
    edit(next);
  };
  return (
    <form
      className="grid gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed === undefined) return;
        const rest = then.filter((key) => key.column !== column);
        apply({
          sort: column
            ? [{ column, direction, ...(value !== "current" && { value }) }, ...rest]
            : [],
          limit: parsed,
        });
      }}
    >
      {navigation}
      <p className="text-2xs text-secondary">
        {limitable(payload) ? "先排名，再取前 N 项。" : "排名会重新查询。"}
        {hasTableSort && "表头排序只改变当前结果的顺序。"}
      </p>
      <fieldset
        aria-label="排名依据"
        className="m-0 pa-fade-y max-h-48 space-y-0.5 overflow-y-auto border-0 p-0"
      >
        {[{ key: "", title: "默认顺序" }, ...columns].map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={column === c.key}
            className={menuItem}
            onClick={() => {
              setColumn(c.key);
              setValue("current");
            }}
          >
            <span className="truncate">{c.title}</span>
            {column === c.key && <Check className="size-3.5 shrink-0 text-blue-base" />}
          </button>
        ))}
      </fieldset>
      {view.compare_to && measure && (
        <Segmented
          label="排名数值"
          value={value}
          onChange={setValue}
          options={[
            { value: "current", label: "当前值" },
            { value: "delta", label: "差值" },
            { value: "abs_delta", label: "绝对差" },
            ...(!isPercent(measure) ? [{ value: "pct_change" as const, label: "变化率" }] : []),
          ]}
        />
      )}
      {column && (
        <Segmented
          label="排名方向"
          value={direction}
          options={[
            { value: "desc", label: "降序" },
            { value: "asc", label: "升序" },
          ]}
          onChange={setDirection}
        />
      )}
      {column && then.length > 0 && (
        <p className="text-2xs text-secondary">
          相同时再按{then.map((key) => title(key.column)).join("、")}排序
        </p>
      )}
      {limitable(payload) && (
        <label className="grid gap-1 text-2xs text-secondary">
          前 N 项（留空看全部）
          <input
            className={field}
            inputMode="numeric"
            placeholder={LIMIT_RANGE}
            aria-invalid={parsed === undefined}
            aria-describedby={parsed === undefined ? hintId : undefined}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
      )}
      {parsed === undefined && (
        <p id={hintId} role="alert" className="text-2xs text-negative">
          请输入 {LIMIT_RANGE} 的整数，留空看全部
        </p>
      )}
      <PopupFooter>
        {(sort || view.limit !== undefined) && (
          <button
            type="button"
            className={quietButton}
            onClick={() => apply({ sort: [], limit: null })}
          >
            清除排名与限制
          </button>
        )}
        <button type="submit" className={primaryButton} disabled={parsed === undefined}>
          应用排名
        </button>
      </PopupFooter>
    </form>
  );
}
