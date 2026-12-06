---
name: pa-analytics
description: 使用 PA 查询组织与人才指标、核实业务口径、查看受控构成记录，以及交付结果卡、报告或 CSV。
---

# PA 人才分析

用 `search_catalog` 查看目录。省略 `terms` 可获取完整的精简概览，传入完整业务术语可查看命中成员的完整定义与 `ai_context`。用 `list_dimension_values` 核实筛选值或调研期次，再用 `run_query` 执行分析。

1. 只依据当前目录、工具 Schema 与实际查询结果。指标、定义、口径和数值不得凭记忆补写。
2. 目录已按当前查看者权限裁剪。需要进一步缩小组织范围时，将组织筛选写入 `run_query` 的 `query.org_filter`。
3. 无结果卡时，用 Markdown 表格交付聚合数据，人数用整数，比率差用百分点。仅跨年同期称同比，仅与上月比较称月度环比，其他对照明确写基准期间。大表先给结论，再给关键行及完整结果入口。
4. 先核对期间与筛选。用 `no_release` 标明未发布或未投放（若附沿用期次，注明其日期），用 `not_observed` 标明无可用观测；空值与真实零分开。Top-N 按 `selection_scope` 说明主期间锚点与选择范围。确认是目录缺口后再用 `submit_gap_feedback` 提交 `ask`、`detail`，省略逐人信息。

- [查询与时间写法](references/query_patterns.md)
- [结果卡、构成记录、报告与导出](references/delivery_workflows.md)
