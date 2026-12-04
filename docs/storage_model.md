# PA 存储模型

SQLite 仅保存分析定义、呈现视图、报告、看板、导出票据、业务术语与最少量使用日志；查询结果、`RenderBundle`、CSV、明细记录与只读 parquet 均不入库。表结构唯一真源为 [`app_database.ts`](../server/src/storage/app_database.ts)。

## 1. 对象身份与关系

- **Analysis**：不可变的数据问题定义。
- **View**：不可变的呈现选择，通过 `analysis_id` 引用 `Analysis`，分别保存 `view_intent` 与 `view_preferences`；新建 View 不复制 Analysis。
- **Report**：可变业务对象，指向当前 `view_id`；`ReportRevision` 保存历史名称与历史 `view_id`（最多保留最近 20 个版本）。
- **Board**：仅引用 `report_id`，报告改名、恢复版本或换 View 不影响看板引用。
- **UsageLog**：仅记最少量观测字段，不存原始参数或结果，不可用于重放。
- **BusinessTerm**：与模型目录分表存储，保存标准名、定义、适用场景、别名与关联公开语义成员 ID（仅用于目录导航，不存物理字段或筛选值）；匹配与查重前统一规范化，展示保留原文。

区分持久化协议层的 `view_id` 与 `AnalysisDefinition` 内部节点标识 `result_view_id`。每项数据只存唯一归属对象，其他对象只存引用。

## 2. 写入、重放与生命周期

- 新数据问题须先编译执行成功，再在同一事务内创建 Analysis 与首个 View。改查询生成新 Analysis；仅改呈现生成新 View 且不重查；MCP 重跑已有 Analysis 时基于当前数据生成新 View，原 Analysis 不变。
- 保存 Report 仅命名 View；更新、归档与恢复通过版本号 CAS 防并发覆盖，变更前写入历史版本。权限、引用完整性与审计校验均在应用服务层执行。
- 每次打开 View、Report、Board、导出或下钻明细，均按 `view_id` 取回定义、按当前查看者重新授权并实时查询当前数据，不信任客户端拼接条件。
- `RenderBundle` 仅归属单次响应。Report 可缓存所有者最近布局提示，但不入版本历史，换 View 时作废。
- **留存与校验**：被当前或历史 Report 引用的 View 及其 Analysis 受保护；未受保护 Analysis 保留 180 天；UsageLog 保留 90 天；ExportTicket 有效期 15 分钟且下载时按所有者当前权限重算；归档 Report 保留历史与看板引用。打开非空库时校验 `PRAGMA user_version` 中的 DDL 摘要，不一致直接报错，由部署环境重建。
