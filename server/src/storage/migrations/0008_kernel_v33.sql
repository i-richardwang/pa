-- 保存 kernel_run 产出时的查看者范围与生效治理快照，用于读取缓存结果与保存制品时校验权限及口径未漂移；历史空快照按失败关闭处理。
ALTER TABLE kernel_run ADD COLUMN viewer_json TEXT CHECK(viewer_json IS NULL OR json_valid(viewer_json));
ALTER TABLE kernel_run ADD COLUMN governance_json TEXT CHECK(governance_json IS NULL OR json_valid(governance_json));
