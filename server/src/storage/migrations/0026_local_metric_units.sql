-- 局部指标定义（0..N 个）随运行记录和已存视图一起持久化。
ALTER TABLE kernel_run ADD COLUMN local_units_json TEXT CHECK(local_units_json IS NULL OR json_valid(local_units_json));
ALTER TABLE kernel_artifact ADD COLUMN local_units_json TEXT CHECK(local_units_json IS NULL OR json_valid(local_units_json));
