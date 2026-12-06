# PA 时间合同

PA 将时间分为三层：查询方通过 `TimeSpec` 声明观察期间与分桶粒度，指标通过 `time_contract` 声明自身在时间桶上的求值规则，引擎解析并输出每个时间桶与结果列的真实覆盖期间。消费方直接读取结果期间元数据，不根据指标名或物理查询反推。

可执行合同与真源：

| 内容 | 真源 |
| --- | --- |
| 查询时间选择与指标时间合同 Schema | [`packages/semantic/src/time_contract.ts`](../packages/semantic/src/time_contract.ts) |
| 查询列与可行性校验 | [`packages/semantic/src/query_ir.ts`](../packages/semantic/src/query_ir.ts) |
| 语义包时间校验与推导 | [`packages/semantic/src/package_schema.ts`](../packages/semantic/src/package_schema.ts) |
| 结果期间公开结构 | [`packages/semantic/src/query_result.ts`](../packages/semantic/src/query_result.ts) |
| 引擎时间计划与扫描区间解析 | [`server/src/engine/time_plan.ts`](../server/src/engine/time_plan.ts) |

## 1. 查询时间语义

- `SemanticQuery.time` 支持两类时间轴：日历窗口（`latest_month`、`month`、`quarter`、`year`、`ytd`、`trailing`、`range`）与观测期次窗口（`observation`）。日历窗口的 `grain`（`month` / `quarter` / `year` / `total`）决定输出分桶，单次查询主期间与对照期间合计不超过 120 个桶。
- 相对窗口（`latest_month`、`ytd`、`trailing`）以时间源的 `actualThrough`（缺省回退快照 `as_of_month`）为终点随数据发布滚动；指定具体月份、季度、年份或 `range` 则固定不变。
- 日历窗口含 `latest_month`，可用 `compare` 选择 `previous_period`（紧邻等长上一期）、`previous_year`（前移 12 个月）或 `{ kind: "custom", from, to }`（可覆盖不等长基准）。`ytd` 覆盖当年 1 月至终点月，支持 `previous_year` 和 `custom`。
- 主桶与对照桶一一配对且查询含随共享期间变化的列时，服务端发布 `metadata.comparison_pairs` 和 `comparison_deltas`。数量类指标返回相对变化率，比率返回百分点差。任一单元格缺值或受保护时差值留空，相对变化率的基准为零时也留空。固定期间指标列及仅依赖固定期间列和常数的计算列省略逐桶与整段差值。
- 整段合计通过 `result.totals` 提供，引擎将 `grain` 折叠为 `total`，对支持整段粒度的列独立求值。多期次观测趋势省略整段合计。不等长窗口可比较整段合计。

## 2. 指标时间合同与数据集模式

- 每个指标必须声明 `time_contract`：`aggregation`（`last` / `sum` / `average` / `recompute`）、`window`（`selected` / `ytd` / `{ rolling_months: N }`），以及推导并校验的 `value_basis`（`bucket_end` / `whole_bucket` / `ytd` / `rolling`）和可选 `time_constraints`（`grain: "month"`、`year_scoped: true`、`comparison: "explicit_only"`、`observation_dimension`）。
- `value_basis` 说明数值实际覆盖时间桶的哪一段，`time_constraints` 约束查询侧可选的粒度、跨年、对照方式与期次维度，两者正交、不互代。
- 数据集通过 `period_mode` 区分存储语义：
  - `monthly`（默认）：月度切片，`aggregation: "last"` 必须搭配 `window: "selected"`，扫描桶末单月 `b.to`。
  - `ytd_snapshot`：仅限日历时间源，要求指标声明 `aggregation: "last"` + `window: "ytd"` 且为单切片聚合；查询三月底的年累计指标时，汇总与明细均只读取三月发布的切片，同时对外报告一月至三月（`YYYY-01..b.to`）；若三月切片尚未发布，取值为空并标记 `no_release`。
- 复合指标在加载时校验各组成指标的时间轴一致（不得混用日历轴与观测轴）及窗口兼容；`aggregation: "recompute"` 允许将流量分子与 `selected` + `last` 存量分母组合重算。

## 3. 时间源与结果公开

- `package.yml` 的 `time_sources` 声明业务时钟：每个包至多一个 `primary: true` 主时钟；时钟分 `calendar` 与 `observation` 两类，各自绑定同一时钟的 `anchor_dataset`；可选无环 `reference_source`（如编制计划时钟引用实际人员时钟）；`comparison_policy` 区分 `calendar`（允许日历平移对照）与 `explicit_only`（仅允许显式自定义对照或期次对照）。
- 指标的可用期间受各依赖数据集的[发布水位](storage_model.md#数据发布清单)约束。
- 查询结果通过 `metadata.time_context` 公开各可见时钟的 `actualThrough`、`availableThrough` 与观测 `occurrences`，通过 `metadata.buckets` 公开共享查询桶，并在每个指标列公开 `value_basis`、`period`、`observation` 与逐桶 `periods[].evaluated`。占用同一结果行的不同指标可能代表不同实际月份，指标卡、固定列导出与构成记录（`RecordsPage.period_label`）各自读取对应真实期间。
- 主期间在所有列均未发布数据时返回 `time_range_unavailable` 诊断；部分桶尚未发布时对应桶标记 `observation.status: "no_release"`，底层物理列与扫描区间不进入公共协议。

## 4. 原生观测期次与列级独立期间

- **原生观测期次**：观测事实仅在真实投放期写入，时间源绑定 `id_dimension`、`date_dimension` 及可选 `title_dimension`。`observation` 窗口支持 `latest`、`last_n`、`occurrences`、`occurrence`（含可选 `compare_id`）、`as_of` 与 `trend`（按实际日期排序，同月允许多期）。按日历期间查询观测指标时，先在当前查看者可见期次上选取截至期末最近一期（`date <= b.to`），再应用业务筛选与分组：当期有投放标记 `observed`，无新投放沿用前期标记 `no_release` 并附沿用期次，首期之前标记 `not_observed`，已选期次无有效样本的分组留空。
- **列级独立期间**：`SemanticQuery.columns` 中每个 `kind: "metric"` 列可独立声明 `column.time`，限定为单期间日历或观测选择（不含 `compare`、多桶 `grain`、`trend`、`last_n`、`occurrences` 或 `compare_id`）。滚动窗口以该指标所属时间源的 `actualThrough` 为截止月；看板默认期间覆盖只作用于继承共享期间的列，固定期间列保留自身期间并通过 `column.period` 与 `column.periods` 公开实际覆盖期间与观测状态。
