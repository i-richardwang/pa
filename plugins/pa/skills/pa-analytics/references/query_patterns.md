# 查询模式

一次 `run_query` 可以在同一组维度键上对齐多项正式指标。以下示例使用 Demo 成员；实际成员及允许的时间条件以 `search_catalog` 为准。

```json
{
  "query": {
    "dimensions": ["organization_name"],
    "time": {"kind": "latest_month"},
    "columns": [
      {"key": "headcount", "kind": "metric", "metric": "active_headcount"},
      {"key": "baseline", "kind": "metric", "metric": "active_headcount", "time": {"kind": "month", "month": "2025-12"}}
    ],
    "sort": {"by": "headcount", "direction": "desc"}
  },
  "presentation": {"type": "table"}
}
```

- 查询级 `time` 为共享期间。单列独立时间写入指标列的 `time`，选择单个期间。调研期次先通过 `list_dimension_values` 枚举，再使用 `{"kind":"observation","selection":{"kind":"occurrence","id":"…"}}`。
- 共享人群写入 `query.filters`，特定指标的人群写入指标列的 `filters`。离散筛选示例为 `{"dimension":"organization_name","op":"one_of","value":["…"]}`。
- 先选择正式跨事实指标。获准的结构占比列使用 `kind: "percent_of_total"`、`key`、`metric` 和 `over_dimension`。逐行计算列使用 `kind: "calc"`、`key`、`title`，并在 `expr` 中以 `left`、`right` 引用来源列键。
- 总计使用 `summary: "grand_total"` 并读取 `summary_rows`。指标时间合同决定快照、期间、累计或滚动取值，尤其要避免对快照和比率自行跨月加总。
