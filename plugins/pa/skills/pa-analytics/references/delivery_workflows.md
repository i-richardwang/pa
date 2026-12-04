# 结果交付流程

## 结果卡与继续编辑

- `show_analysis` 仅打开已有 `view_id`（不重查）；打开后确认并仅补充必要口径或异常，用户要求解读时再给结论。
- 仅换图型或布局：用 `rerun_analysis(analysis_id, view)` 生成新 `view_id`。
- 改查询条件：先 `load_analysis_result(view_id)` 取回完整 `analysis` 与 `view_intent`，只改需求变更部分再调用 `run_analysis`。

## 受控人员记录

人员名单只能从聚合结果的单个指标格打开，不可作为维度查询：

1. 选用 `records_available: true` 的指标（比率按绑定人群展开）。
2. 查询不设分组维度，筛选条件写入 `filters`，收敛为单个时间桶与单行结果。
3. 调用 `show_records(view_id=...)`（多可展开指标时指定 `metric_id`）。
4. 打开后仅确认并说明必要口径或限制，不在回复中复述姓名、工号或其他逐人字段。

只要人数时查聚合指标；`export_result` 仅导出聚合结果，不导出人员名单。

## 报告与导出

- 仅在用户要求保存、分享或复用时调 `save_report`；`find_report` 返回当前 `analysis_id` 与 `view_id`，直接展示用 `show_analysis`。
- 改报告呈现：`rerun_analysis` → `update_report`；改报告数据问题：`load_analysis_result` → `run_analysis` → `update_report`。更新时传最新 `if_revision`，冲突时重读而不覆盖。
- 用户需要文件时调 `export_result(view_id=...)`（派生结果不可直接导出；跨期组合表支持直接导出且 CSV 表头保留每列期间与调研期次）。客户端无法展示附件时转述 `url` 与过期时间。

## 文本交付

无结果卡时正文交付：多行用 Markdown 表格，人数取整，比例按结果格式展示，率差用百分点；仅等长且日历对齐的两期称同比/环比，其余称基准比较并说明区间。结果过长时先给摘要，再按需缩窄或导出。
