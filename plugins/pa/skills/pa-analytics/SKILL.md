---
name: pa-analytics
description: 查询 PA 组织与人才数据，支持人员规模、流动、编制、调研期次、跨期组合表、受控人员记录、报告和 CSV 导出。
---

# PA 人才分析

以当前部署的 Catalog、工具 schema 和查询结果为准，不凭指标名称、示例或历史经验补造口径。

## 查询流程

1. 先用一次 `catalog(terms=[...])` 提交问题中的全部完整业务概念，避免无条件拉取全量目录。
2. 依据返回的成员说明、`ai_context` 与 `term_resolutions` 选定语义 `id`：
   - `related_members` 仅用于定位成员，不是过滤值。
   - 术语命中多义时，先结合上下文排除不成立项；仍有歧义再向用户确认。
   - `term_knowledge_status: unavailable` 时不可自行补全术语定义；`unmatched_terms` 可换明确同义词重试，仍无则直接说明不支持，不拼算近似指标。
3. 严格遵守共同支持的 `query_capabilities`、`time.constraints` 与 `report_calculations`；过滤值不确定时用 `values_of` 核实。
4. 用 `run_analysis` 执行：同期间、同分组多指标放 `analysis.query`；同实体跨期或指定调研期次并列放 `analysis.composition` + `table`。优先用正式指标。
5. 按结果中的 `time`、`column_time_basis`、`totals`、`view.observations`（调研）与 `view.column_periods`（组合表），结合 `data_as_of`、`time_context`、`observation_scopes`、`display_notes` 解读口径。
6. 保留 `analysis_id` 与 `view_id`；客户端支持 `show_analysis` 时打开结果卡，用户要求解读时再补充结论。

## 判断原则

- 指标、时间、人群、组织、对比方式由用户决定，不主动扩题。
- 仅在存在未决业务选择时追问；结构化报错能直接修正且不改用户意图时自行修正重试。
- `time.value_basis` 决定值覆盖期间，`time.constraints` 决定可选时间；均以目录为准，不反推也不让用户选内部求值方式。
- Catalog 已按权限裁剪，可见成员可直接使用，不因看似敏感自行拒答。
- 空结果先核对时间、过滤值与权限；仅在目录确实缺少能力时调用 `feedback`（`ask` 仅写业务问题，不含姓名、工号等逐人信息）。

## 参考

- 跨期组合表、调研期次、趋势、跨事实指标、占比、排行与派生：[query_patterns.md](references/query_patterns.md)
- 结果卡、受控人员名单、报告生命周期与导出：[delivery_workflows.md](references/delivery_workflows.md)
