---
name: pa-analytics
description: 使用 PA v2 查询组织与人才指标、各列独立期间和受控单元格记录，展示结果卡、保存报告或导出聚合数据。
---

# PA 人才分析

先用 `search_catalog` 的 `terms` 数组提交完整业务概念，按命中的术语、别名、成员说明与 `ai_context` 确定口径。仅使用当前查看者可见的成员；遇到多义术语时结合上下文确认。用 `list_dimension_values` 核实分组值和调研期次。

用 `run_query` 提交统一的 `query` 和可选 `presentation`。解读各列的时间与格式、实际观测范围、抑制和汇总信息。需要业务取舍时请用户确认；结构化校验错误可根据诊断修正。确有目录缺口时用 `submit_gap_feedback` 提交 `ask`、`detail`，省略逐人信息。

用户需要交付时，`export_csv` 导出聚合结果，`manage_report` 查找、保存或更新报告。人员明细仅交付到交互卡片或控制台，可分享 `explore_url` 供用户查看。在 MCP Apps 宿主中用 `show_result_card` 显示结果，用 `show_record_card` 展示构成记录。

- [查询结构与时间口径](references/query_patterns.md)
- [结果、记录与报告交付](references/delivery_workflows.md)
