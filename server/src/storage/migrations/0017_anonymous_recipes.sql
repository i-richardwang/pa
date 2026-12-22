-- 未登记的配方随运行保存：打开、重算与保存卡片时据此还原计算逻辑。
ALTER TABLE kernel_run ADD COLUMN recipe_json TEXT CHECK(recipe_json IS NULL OR json_valid(recipe_json));
