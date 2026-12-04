# 查询模式

## 多指标与趋势

- 同分组、筛选与业务时间坐标的多指标放进同一次 `analysis.query`，由服务端按各指标时间合同对齐求值；行结构或业务问题不同时再拆分调用。
- 趋势按用户要求的月或年粒度查询，不在客户端跨月累加快照、平均比率或误读 YTD。

## 调研期次与跨期组合表

- **调研期次**：看每次投放变化用 `observation` 的 `trend`；指定一期时先对 `time.constraints.observation` 维度调 `values_of` 获取编码再用 `occurrence`；查截至某日最近一期用 `as_of`。
- **跨期组合表**：同实体并列不同期间或指定期次时使用 `analysis.composition` + `table`，`group_by` 选目录中带 `entity_label` 的实体键维度，每列独立选期（自然期间按整段求单值，滚动窗口以该指标 `data_as_of` 为终点），共享筛选放 `composition.filters`。默认取各列实体并集，需要固定某列实体作行集合时设 `baseline`。
- **结果解读**：组合表逐列读 `view.column_periods`；调研状态 `no_release` 需同时说明请求期间与实际期次，`not_observed` 表示尚未观测；区分空值与真实零；指标不支持所选行维度时如实说明粒度限制。

## 跨事实、占比、排行与派生

- **跨事实正式指标**：目录已有正式指标时直接查询，不拆查分子分母。
- **结构占比**：选用可加计数指标、互斥维度及允许的 `percent_of_total`；分母由服务端按合同计算，不基于可见行或 Top-N 重算。
- **排行**：仅在用户明确要求排行或限制项数时用 `group_sort`（按主期末桶排名）；回答须说明 `selection_scope`，出现 `sampled` 时不把样本合计当总体。
- **显式派生**：仅在目录无正式指标且用户明确要求逐行算术时用 `derived`（跨两查询时将第二查询放 `derived.joined`）；派生只做逐行算术，来源期间与数值核对 `provenance`。
