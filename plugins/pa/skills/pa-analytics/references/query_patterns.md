# 查询模式

同一个 `run_query` 可在标准维度键上对齐多个正式指标。示例使用 Demo 成员，实际成员及时间约束从当前目录读取。

```json
{
  "query": {
    "dimensions": ["organization_name", "job_level_band"],
    "org_filter": {"organizations": ["示例科技有限公司"]},
    "time": {"kind": "latest_month", "compare": "previous_year"},
    "columns": [
      {"key": "headcount", "kind": "metric", "metric": "active_headcount"}
    ],
    "having": [{"column": "headcount", "op": "is_not_null"}],
    "sort": {"by": "headcount", "dimension": "job_level_band", "direction": "desc", "limit": 5}
  },
  "presentation": {"type": "table"}
}
```

- `latest_month` 随指标时间源滚动，可用 `compare` 选择上一期、上年同期或自定义基准；差值直接读 `comparison_deltas`，用 `metadata.comparison_pairs` 定位对照桶。独立指标列的 `time` 只选单个期间。调研期次先用 `list_dimension_values` 枚举，再用 `{"kind":"observation","selection":{"kind":"occurrence","id":"…"}}` 选择。
- 组织范围用 `query.org_filter` 下的 `organizations` 或 `department_ids` 指定，并与查看者权限相交。共享业务条件写入 `query.filters`，指标专属条件写入指标列的 `filters`。
- 多维指标 Top-N 可用 `sort.dimension` 按指定层级排名并保留该层级入选项的细分。按维度值排序用 `sort.by: "dimension"` 并指定 `sort.dimension`。
- `having` 筛选结果列，例如 `{"column":"headcount","op":"ne","value":0}`。判空用 `is_null` 或 `is_not_null`，省略 `value`。受保护的单元格不能满足任何 `having` 谓词，包括判空。
- 结构占比使用 `percent_of_total`，并指明 `metric` 和 `over_dimension`。逐行 `calc` 的 `expr.left`、`expr.right` 可引用列键或用 `{"literal":100}` 表示常数，至少一项须引用结果列。
- 省略 `presentation` 时按查询形态取默认图型：多期间为折线，单期间带维度为柱图，单期间无维度为指标卡；带总计或该图型画不全默认指标时为表格。需要其他呈现时显式传入 `presentation`。
- 总计请求使用 `summary: "grand_total"` 并读取 `summary_rows`。整段指标值与其对照读 `result.totals`。
