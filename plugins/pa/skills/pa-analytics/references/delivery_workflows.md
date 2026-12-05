# 结果交付

`run_query` 返回 `run_id`、`query`、`presentation`、`result` 和 `explore_url`。用 `show_result_card({"run_id":"…"})` 展示结果，或提供 `explore_url` 让用户继续精调。卡片的样式调整在客户端完成。

## 构成记录

选择可下钻指标的具体单元格。用 `show_record_card` 在卡片中展示，或分享运行结果的 `explore_url` 供用户在控制台查看。对于已有查询，传入 `run_id`、指标列键 `column`、结果维度坐标 `cell_coordinates`，必要时指定 `bucket_idx`。用户可在卡片内搜索、排序和翻页。逐人字段仅供界面渲染，模型收到的摘要只包含记录集和匹配数量等元数据。

## 报告与导出

`manage_report` 的 `action` 支持 `find`、`save` 和 `update`。查找可传 `search` 与 `scope`。保存需要 `name` 和 `query`，按用户意图选择 `visibility` 及 `presentation`。更新需要 `report_id` 和最新 `if_revision`；发生冲突先重新读取。结果在 `reports` 数组中。

用户需要文件时调用 `export_csv({"run_id":"…"})`，交付返回的 `download_url` 及 `expires_at`。下载按当前权限执行。无卡片宿主时，可展示聚合表和必要的期间、单位、缺失值说明。
