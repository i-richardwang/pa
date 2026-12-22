import { ArrowDownUp, Check } from "lucide-react";
import { useId, useState } from "react";
import { resultShape } from "../../compiler/chart_decision.ts";
import { columnTitle, LIMIT_MAX, parseLimit } from "../../view_edit.ts";
import {
  ControlPopup,
  field,
  menuItem,
  PopupFooter,
  primaryButton,
  quietButton,
  Segmented,
} from "../control_kit.tsx";
import type { EditControlProps } from "./control_props.ts";

export function SortControl({ payload, host, edit }: EditControlProps) {
  const view = payload.view_spec;
  const [sort, ...then] = view.sort ?? [];
  const [open, setOpen] = useState(false);
  const [column, setColumn] = useState("");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState("");
  const parsed = parseLimit(limit);
  const hintId = useId();
  // Over several clocks a row limit cuts through the groups, so it can be lifted but not set.
  const limitable = view.limit !== undefined || resultShape(payload).clocks <= 1;
  const title = (key: string) => columnTitle(key, host.dimensions, payload.columns);
  const columns = payload.columns.filter((c) => c.role !== "clock");
  const apply = (next: { sort: NonNullable<typeof view.sort>; limit: number | null }) => {
    setOpen(false);
    edit(next);
  };
  const summary = [
    sort && `${title(sort.column)}${sort.direction === "asc" ? "升序" : "降序"}`,
    view.limit !== undefined && `前 ${view.limit} 项`,
  ].filter(Boolean);
  return (
    <ControlPopup
      icon={<ArrowDownUp />}
      label="排序"
      value={summary.join(" · ") || undefined}
      popupLabel={limitable ? "排序与前 N 项" : "排序"}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setColumn(sort?.column ?? "");
          setDirection(sort?.direction ?? "desc");
          setLimit(view.limit?.toString() ?? "");
        }
        setOpen(next);
      }}
      disabled={host.busy}
    >
      <form
        className="grid gap-2 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed === undefined) return;
          const rest = then.filter((key) => key.column !== column);
          apply({ sort: column ? [{ column, direction }, ...rest] : [], limit: parsed });
        }}
      >
        <fieldset
          aria-label="排序列"
          className="m-0 max-h-48 space-y-0.5 overflow-y-auto border-0 p-0"
        >
          {[{ key: "", title: "默认顺序" }, ...columns].map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={column === c.key}
              className={menuItem}
              onClick={() => setColumn(c.key)}
            >
              <span className="truncate">{c.title}</span>
              {column === c.key && <Check className="size-3.5 shrink-0 text-positive" />}
            </button>
          ))}
        </fieldset>
        {column && (
          <Segmented
            label="排序方向"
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
        {limitable && (
          <label className="grid gap-1 text-2xs text-secondary">
            前 N 项（留空看全部）
            <input
              className={field}
              inputMode="numeric"
              placeholder={`1–${LIMIT_MAX}`}
              aria-invalid={parsed === undefined}
              aria-describedby={parsed === undefined ? hintId : undefined}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </label>
        )}
        {parsed === undefined && (
          <p id={hintId} role="alert" className="text-2xs text-negative">
            请输入 1–{LIMIT_MAX} 的整数，留空看全部
          </p>
        )}
        <PopupFooter>
          {(sort || view.limit !== undefined) && (
            <button
              type="button"
              className={quietButton}
              onClick={() => apply({ sort: [], limit: null })}
            >
              清除排序与限制
            </button>
          )}
          <button type="submit" className={primaryButton} disabled={parsed === undefined}>
            应用排序
          </button>
        </PopupFooter>
      </form>
    </ControlPopup>
  );
}
