import {
  chartTitles,
  channelPool,
  CHART_SERIES,
  TABLE_SHADING_TOKENS,
  type Presentation,
} from "@pa/result-view";
import {
  assignChannels,
  defaultChannels,
  splitCandidates,
  type QueryResult,
  type VisualPreferences,
} from "@pa/semantic";
export function StylePanel({
  view,
  setView,
  result,
}: {
  view: Presentation;
  setView: (v: Presentation) => void;
  result?: QueryResult;
}) {
  const prefs = view.preferences ?? {},
    change = (v: VisualPreferences) => setView({ ...view, preferences: { ...prefs, ...v } });
  const pool = result ? channelPool(result) : { dimensions: [], measures: [] };
  const channels = view.type === "table" ? undefined : assignChannels(view.type, pool, view);
  const name = (id: string) => result?.columns.find((c) => c.key === id)?.title ?? id;
  return (
    <div className="panelbody">
      <fieldset>
        <legend>呈现方式</legend>
        <div className="chartbuttons">
          {Object.entries(chartTitles).map(([t, title]) => (
            <button
              type="button"
              key={t}
              aria-pressed={view.type === t}
              onClick={() => {
                const type = t as Presentation["type"];
                const defaults = defaultChannels(type, pool);
                setView({
                  type,
                  ...(defaults && !("dimensions" in defaults) ? defaults : {}),
                  preferences: prefs,
                });
              }}
            >
              {title}
            </button>
          ))}
        </div>
      </fieldset>
      {view.type === "table" ? (
        <>
          <label>
            热力着色
            <select
              aria-label="热力着色"
              value={prefs.table_shading ?? ""}
              onChange={(e) =>
                change({
                  table_shading:
                    (e.target.value as VisualPreferences["table_shading"]) || undefined,
                })
              }
            >
              <option value="">无着色</option>
              {Object.entries(TABLE_SHADING_TOKENS.palettes).map(([key, p]) => (
                <option key={key} value={key}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            指标排列
            <select
              aria-label="指标排列"
              value={prefs.column_axis ?? "columns"}
              onChange={(e) => change({ column_axis: e.target.value as "columns" | "rows" })}
            >
              <option value="columns">按列</option>
              <option value="rows">按行</option>
            </select>
          </label>
        </>
      ) : (
        <>
          {(view.type === "bar" || view.type === "pie") && (
            <label>
              横轴
              <select
                aria-label="横轴"
                value={view.x ?? channels?.x ?? ""}
                onChange={(e) =>
                  setView({
                    ...view,
                    x: e.target.value || undefined,
                    groupBy: view.groupBy === e.target.value ? undefined : view.groupBy,
                  })
                }
              >
                <option value="">自动</option>
                {pool.dimensions.map((d) => (
                  <option key={d} value={d}>
                    {name(d)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(view.type === "bar" || view.type === "line") && (
            <label>
              系列分组
              <select
                aria-label="系列分组"
                value={view.groupBy ?? channels?.groupBy ?? ""}
                onChange={(e) => setView({ ...view, groupBy: e.target.value || undefined })}
              >
                <option value="">自动</option>
                {splitCandidates(view.type, pool).map((d) => (
                  <option key={d} value={d}>
                    {name(d)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={!!prefs.show_labels}
              onChange={(e) => change({ show_labels: e.target.checked })}
            />
            显示数值标签
          </label>
          {pool.measures.map((key) => {
            const style = prefs.series?.[key] ?? {},
              edit = (s: typeof style) =>
                change({ series: { ...prefs.series, [key]: { ...style, ...s } } });
            const lastPrimary = channels?.y.length === 1 && channels.y[0] === key;
            return (
              <fieldset key={key}>
                <legend>{name(key)}</legend>
                <label>
                  数值通道
                  <select
                    aria-label="数值通道"
                    value={
                      channels?.y2?.includes(key) ? "y2" : channels?.y.includes(key) ? "y" : ""
                    }
                    onChange={(e) => {
                      const side = e.target.value;
                      const y = (channels?.y ?? []).filter((k) => k !== key),
                        y2 = (channels?.y2 ?? []).filter((k) => k !== key);
                      if (side === "y" && (view.type === "pie" || channels?.groupBy)) {
                        setView({ ...view, y: [key], y2: undefined });
                        return;
                      }
                      if (side === "y") y.push(key);
                      if (side === "y2") y2.push(key);
                      if (y.length) setView({ ...view, y, y2 });
                    }}
                  >
                    <option value="" disabled={lastPrimary}>
                      不显示
                    </option>
                    <option value="y">主轴 Y</option>
                    {(view.type === "line" || view.type === "bar") && (
                      <option value="y2" disabled={lastPrimary}>
                        次轴 Y2
                      </option>
                    )}
                  </select>
                </label>
                {(view.type === "bar" || view.type === "line") && (
                  <label>
                    系列形态
                    <select
                      aria-label="系列形态"
                      value={style.form ?? view.type}
                      onChange={(e) => edit({ form: e.target.value as "bar" | "line" })}
                    >
                      <option value="bar">柱</option>
                      <option value="line">线</option>
                    </select>
                  </label>
                )}
                <div className="swatches">
                  {CHART_SERIES.map((c) => (
                    <button
                      type="button"
                      key={c.light}
                      aria-label={`${name(key)} 颜色 ${c.light}`}
                      aria-pressed={style.color === c.light}
                      style={{ background: c.light }}
                      onClick={() => edit({ color: c.light })}
                    />
                  ))}
                </div>
              </fieldset>
            );
          })}
        </>
      )}
    </div>
  );
}
