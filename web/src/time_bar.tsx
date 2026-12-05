import type { TimeSpec, Wave } from "@pa/semantic";
import type { Catalog } from "./api.ts";
const titles = {
  latest_month: "最新月份",
  month: "指定月份",
  quarter: "自然季度",
  year: "自然年",
  ytd: "年初至今",
  trailing: "最近时段",
  range: "月份区间",
  observation: "观测期次",
};
export function wavesFor(catalog: Catalog, metrics: string[]) {
  const sources = new Set(
    metrics
      .map((id) => catalog.measures.find((m) => m.id === id)?.domain)
      .map((d) => catalog.domains.find((v) => v.id === d)?.time_source),
  );
  if (sources.size !== 1) return;
  const source = [...sources][0];
  return source ? catalog.time_context[source]?.occurrences : undefined;
}
function MonthPicker({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  const [year, month] = value.split("-");
  return (
    <span className="monthpicker">
      <input
        aria-label={`${label}年份`}
        type="number"
        min="1000"
        max="9999"
        key={year}
        defaultValue={year}
        onBlur={(e) => {
          if (/^[1-9]\d{3}$/.test(e.target.value)) onChange(`${e.target.value}-${month}`);
          else e.target.value = year;
        }}
      />
      <select
        aria-label={`${label}月份`}
        value={month}
        onChange={(e) => onChange(`${year}-${e.target.value}`)}
      >
        {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map((m) => (
          <option key={m} value={m}>
            {Number(m)} 月
          </option>
        ))}
      </select>
    </span>
  );
}
export function TimeBar({
  value,
  onChange,
  anchor,
  waves,
  single = false,
}: {
  value: TimeSpec;
  onChange: (v: TimeSpec) => void;
  anchor: string;
  waves?: Wave[];
  single?: boolean;
}) {
  const year = Number(anchor.slice(0, 4)),
    kind = value.kind;
  function changeKind(k: TimeSpec["kind"]) {
    const grain = single ? "total" : "month";
    const defaults: Record<TimeSpec["kind"], TimeSpec> = {
      latest_month: { kind: "latest_month" },
      month: { kind: "month", month: anchor },
      quarter: { kind: "quarter", year, quarter: Math.ceil(Number(anchor.slice(-2)) / 3), grain },
      year: { kind: "year", year, grain },
      ytd: { kind: "ytd", grain },
      range: { kind: "range", from: `${anchor.slice(0, 4)}-01`, to: anchor, grain },
      trailing: { kind: "trailing", count: 6, unit: "month", grain },
      observation: { kind: "observation", selection: { kind: "latest" } },
    };
    onChange(defaults[k]);
  }
  const sorted = [...(waves ?? [])].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const setTrend = (n: number) =>
    onChange({
      kind: "observation",
      selection: { kind: "last_n", count: n },
    });
  return (
    <div className="time-controls">
      <select
        aria-label="时间模式"
        value={kind}
        onChange={(e) => changeKind(e.target.value as typeof kind)}
      >
        {Object.entries(titles)
          .filter(([k]) => k !== "observation" || waves || kind === "observation")
          .map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
      </select>
      {value.kind === "month" && (
        <MonthPicker
          label="期间"
          value={value.month}
          onChange={(month) => onChange({ ...value, month })}
        />
      )}
      {"year" in value && (
        <input
          aria-label="年份"
          type="number"
          min="1000"
          max="9999"
          value={value.year}
          onChange={(e) => onChange({ ...value, year: Number(e.target.value) })}
        />
      )}
      {value.kind === "quarter" && (
        <select
          aria-label="季度"
          value={value.quarter}
          onChange={(e) => onChange({ ...value, quarter: Number(e.target.value) })}
        >
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              Q{n}
            </option>
          ))}
        </select>
      )}
      {value.kind === "range" && (
        <>
          <MonthPicker
            label="起始"
            value={value.from}
            onChange={(from) => onChange({ ...value, from })}
          />{" "}
          至{" "}
          <MonthPicker
            label="结束"
            value={value.to}
            onChange={(to) => onChange({ ...value, to })}
          />
        </>
      )}
      {value.kind === "trailing" && (
        <>
          <input
            aria-label="最近期数"
            type="number"
            min={1}
            max={9999}
            value={value.count}
            onChange={(e) => onChange({ ...value, count: Math.max(1, Number(e.target.value)) })}
          />
          <select
            aria-label="时段单位"
            value={value.unit}
            onChange={(e) => onChange({ ...value, unit: e.target.value as typeof value.unit })}
          >
            <option value="month">月</option>
            <option value="quarter">季</option>
            <option value="year">年</option>
          </select>
        </>
      )}
      {!single && (value.kind === "quarter" || "grain" in value) && (
        <select
          aria-label="时间粒度"
          value={value.grain ?? "total"}
          onChange={(e) => onChange({ ...value, grain: e.target.value } as TimeSpec)}
        >
          {Object.entries({ total: "期间合计", month: "按月", quarter: "按季", year: "按年" })
            .filter(
              ([g]) =>
                g === "total" ||
                g === "month" ||
                (value.kind !== "quarter" &&
                  (g !== "year" || value.kind === "range" || value.kind === "trailing")),
            )
            .map(([g, l]) => (
              <option key={g} value={g}>
                {l}
              </option>
            ))}
        </select>
      )}
      {!single && kind !== "observation" && (
        <select
          aria-label="同期比较"
          value={
            "compare" in value
              ? typeof value.compare === "object"
                ? "custom"
                : (value.compare ?? "")
              : ""
          }
          onChange={(e) => {
            const base = kind === "latest_month" ? { kind: "month", month: anchor } : value;
            onChange({ ...base, compare: e.target.value || undefined } as TimeSpec);
          }}
        >
          <option value="">无对比</option>
          {kind !== "ytd" && <option value="previous_period">上一期间</option>}
          <option value="previous_year">去年同期</option>
          {"compare" in value && typeof value.compare === "object" && (
            <option value="custom">自定义基期</option>
          )}
        </select>
      )}
      {value.kind === "observation" && (
        <>
          <select
            aria-label="观测期次"
            value={
              value.selection.kind === "occurrence"
                ? `id:${value.selection.id}`
                : value.selection.kind
            }
            onChange={(e) => {
              const s = e.target.value;
              if (s === "last_n") setTrend(3);
              else if (s === "occurrences" && sorted.length)
                onChange({
                  kind: "observation",
                  selection: { kind: "occurrences", ids: [sorted.at(-1)!.id] },
                });
              else
                onChange({
                  kind: "observation",
                  selection:
                    s === "latest" ? { kind: "latest" } : { kind: "occurrence", id: s.slice(3) },
                });
            }}
          >
            <option value="latest">最新期次</option>
            {!single && (
              <>
                <option value="last_n">最近 N 次</option>
                <option disabled={!sorted.length} value="occurrences">
                  选择多个期次
                </option>
              </>
            )}
            {value.selection.kind === "trend" && <option value="trend">指定日期区间</option>}
            {sorted.map((w) => (
              <option key={w.id} value={`id:${w.id}`}>
                {w.title} · {w.date}
              </option>
            ))}
            {value.selection.kind === "as_of" && (
              <option value="as_of">截至 {value.selection.date}</option>
            )}
          </select>
          {value.selection.kind === "last_n" && (
            <input
              aria-label="期次数"
              type="number"
              min={1}
              value={value.selection.count}
              onChange={(e) => setTrend(Math.max(1, Number(e.target.value)))}
            />
          )}
          {value.selection.kind === "occurrences" && (
            <select
              multiple
              aria-label="指定期次"
              value={value.selection.ids}
              onChange={(e) => {
                const ids = Array.from(e.target.selectedOptions, (o) => o.value);
                if (ids.length) onChange({ ...value, selection: { kind: "occurrences", ids } });
              }}
            >
              {sorted.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title}
                </option>
              ))}
            </select>
          )}
          {!single && value.selection.kind === "occurrence" && (
            <select
              aria-label="对比期次"
              value={value.selection.compare_id ?? ""}
              onChange={(e) => {
                if (value.selection.kind === "occurrence")
                  onChange({
                    ...value,
                    selection: { ...value.selection, compare_id: e.target.value || undefined },
                  });
              }}
            >
              <option value="">无对比</option>
              {sorted.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title}
                </option>
              ))}
            </select>
          )}
        </>
      )}
    </div>
  );
}
