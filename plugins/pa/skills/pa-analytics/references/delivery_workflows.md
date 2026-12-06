# 结果交付

`run_query` 返回 `run_id`、`query`、`presentation`、`result` 和 `explore_url`。模型最多收到 200 条明细，超出时读取 `truncated_for_model` 和 `total_rows`。用 `show_result_card({"run_id":"…"})` 展示完整交互结果（最多 2,000 条明细），或分享 `explore_url`。超过交互上限时缩小查询范围。

按 `run_id` 调用 `show_result_card`、`inspect_records` 或下载 `export_csv` 签发的文件时，服务端按当前权限使用该运行的快照指纹。数据版本更新后，重新执行查询并用新的 `run_id` 获取结果、核对单元格坐标或签发导出票据。

## 构成记录

对可下钻的具体单元格调用 `show_record_card`。已有运行传入 `run_id`、指标列键 `column`、分组坐标 `cell_coordinates`，多期间时指定 `bucket_idx`。卡片用 `inspect_records` 在授权范围内搜索、排序和翻页。逐人字段仅在卡片或控制台显示，模型使用记录集与匹配数量等摘要。

## 报告与导出

- 用只读工具 `find_reports` 按 `search` 和 `scope` 查找可见报告。结果包含报告链接和修订号。
- 用 `manage_report` 保存时提供 `name`，并选择 `query` 或本人的 `from_run_id`。引用运行会复用查询条件与呈现设置，更新也可引用运行。更新、归档和恢复遇到修订冲突时，先读取当前版本。
- `export_csv({"run_id":"…"})` 返回同一限时票据的 `resource_uri`（`pa://export/{ticket}`）、`download_url` 和 `expires_at`。MCP 资源限 10 MiB。超限或宿主下载桥接失败时，使用 `download_url` 在已登录的浏览器中流式下载。CSV 使用包含总计行的聚合长表。
