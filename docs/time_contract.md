# PA 时间合同

PA 将时间分为三层：查询方声明观察期间，指标声明自身在时间桶上的求值规则，服务端编译并输出真实覆盖期间。消费方直接读取结果期间，不根据指标名或物理查询反推。

输入/输出 Schema 以 [`time_contract.ts`](../server/src/semantic_core/time_contract.ts) 和 [`metric_time_contract.ts`](../server/src/semantic_core/metric_time_contract.ts) 为准。

## 1. 查询时间语义

- `window` 同时决定观察期间与输出粒度；相对窗口以数据源 `actual_through` 为终点随数据滚动，指定具体月份或区间则固定不变。
- `previous_period` 为紧邻等长上一期，`previous_year` 为去年同月/同期；不等长期间仅能用显式自定义对照，统称“基准比较”，不称同比或环比。
- YTD 覆盖当年 1 月至窗口终点月，其去年同期为整个窗口前移一个日历年。
- 整段合计通过结果 `totals` 提供，与序列输出粒度独立；业务时间只解析一次并贯穿所有衍生计算。

## 2. 指标时间合同与目录投影

- 所有公开指标及运行时依赖的内部指标均须声明 `meta.time_contract`（`aggregation`、`window`、可选 `grain: month`）；`window: year_to_date` 与 `grain: month` 互斥。复合比率指标从组成指标逐层推导，无法唯一确定时拒绝加载。
- 目录将合同拆成两个正交字段：`time.value_basis` 说明指标值实际覆盖时间桶的哪一段，`time.constraints` 说明用户可选的粒度、跨年、对照与期次维度限制，两者不互代。
- `grain: month` 的指标在跨月查询中无整段值，合计退化为取终点月值并标记 `degraded: true`。

## 3. 时间源与结果公开

- `semantic_package.yml.time_sources` 声明业务时钟：每个包有且只有一个 `primary` 时钟；`plan` 时钟可引用 `actual` 时钟作为实际截止边界；`comparison_policy` 区分 `calendar`（允许日历平移对照）与 `explicit_only`（非连续观测数据，仅允许显式自定义对照）。
- 直接查询由 `view.time`、`view.column_time_basis` 与 `view.totals` 共同确定每个单元格的真实覆盖期间；派生结果中透传列沿用源基准，公式列通过 `provenance` 标明来源期间，多源不可合并时逐列标注。
- 物理时间窗口、子查询数与 Cube 时间成员不进入公共协议；更换物理绑定不得改变公共列业务含义。

## 4. 原生观测期次与跨期组合列

- **原生观测期次**：观测事实仅在真实投放期写入，时间源声明期次 ID 与日期（`YYYY-MM-DD`）。`observation` 窗口支持 `occurrence`、`as_of` 与 `trend`（按实际日期排序，同月允许多期）。按自然期间查询观测指标时，先在当前账号可见期次上选期，再应用业务筛选与分组；期间无新投放时取截至期末最近一期并标记 `no_release`，首期之前标记 `not_observed`，已选期次无有效样本的组留空。
- **跨期组合列**：每列独立指定自然期间（整段求单值）、指定期次或截至日最近一期，滚动窗口以该指标 `data_as_of` 为截止月；结果通过 `view.column_periods` 公开每列的请求期间、实际期间与适用期次。
