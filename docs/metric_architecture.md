# 正式指标架构

核心原则：**每张宽事实表各自独立，由内嵌 DuckDB 直读不可变 Parquet 快照；跨事实指标在声明式语义包的依赖图中声明，查询时拆为单表子查询（leg），各自完成权限裁剪、时间解析与聚合，再按标准维度键对齐并重算。**

对外协议只暴露正式指标、公开维度和业务时间；物理表路径、物理列名、内部成员与中间 SQL 不外泄。时间语义见 [`time_contract.md`](./time_contract.md)，呈现规则见 [`presentation_contract.md`](./presentation_contract.md)，数据发布清单见 [`storage_model.md`](./storage_model.md)。

可执行合同与真源：

| 内容 | 真源 |
| --- | --- |
| 语义包结构、成员声明与装配校验 | [`packages/semantic/src/package_schema.ts`](../packages/semantic/src/package_schema.ts)、[`package_members.ts`](../packages/semantic/src/package_members.ts) |
| 语义查询 IR 与共享可行性校验 | [`packages/semantic/src/query_ir.ts`](../packages/semantic/src/query_ir.ts) |
| 权限裁剪、SQL 编译、执行与受控明细 | [`server/src/engine/access_control.ts`](../server/src/engine/access_control.ts)、[`sql_compiler.ts`](../server/src/engine/sql_compiler.ts)、[`query_executor.ts`](../server/src/engine/query_executor.ts)、[`record_projection.ts`](../server/src/engine/record_projection.ts) |
| 示例语义包 | [`demo/package.yml`](../demo/package.yml) |

## 1. 声明式语义包、事实与指标

- 语义包由 `package.yml`、`datasets/_shared.yml`、`datasets/*.yml`、`metrics/*.yml` 与 `policies.yml` 组成，全部引用路径必须留在包目录内。`package.yml` 声明 `schema_version: 2`、组织权限维度、时间源、业务域（`domains`）与维度分组（`dimension_groups`）；数据集通过 `extends` 继承模板中的维度与层级。
- 每张数据集独立绑定一份 Parquet 文件、`time_source`、`period_mode`、`observation_scope`、`time_columns` 与可选 `record_set`。禁止跨事实原始行 join，也不通过复制宽表绕过正式指标依赖图。
- 叶子指标绑定唯一数据集与声明式聚合（`count`、`count_distinct`、`sum`、`avg`、`min`、`max`、`period_average` 及 `where` 条件）；复合指标在依赖图中声明递归公式（`ratio`、`add`、`sub`、`mul`、`availability_guard` 与显式缺失策略 `missing: "null" | "zero"`）、时间合同、最小样本守卫（`guards: [{ kind: "minimum_support", support_metric, threshold }]`）、不兼容维度及下钻来源（`drilldown.from`）。
- 业务域仅用于目录导航与时钟归属，维度分组仅用于目录归类，两者不参与物理选路。
- 跨数据集的同名公开维度必须具有一致的语义。维度默认互斥，`dimension_kind: overlapping` 表示分类可重叠，可用于分组，不能用作 `percent_of_total.over_dimension`。
- 维度的 `user_note` 以字符串公开。包内声明 `true` 时使用维度说明，`false` 或省略时不输出附注。

## 2. 装配校验与权限裁剪

- 启动与快照刷新时，`assembleSemanticPackage` 结合 `publication.ts` 将语义包与不可变发布快照联合校验：来源重复、未知引用、模板/时钟/指标循环依赖、锚点数据集不匹配、缺少必需列或物理类型不符、内部明细列泄漏到公开维度或组织范围映射，均直接拒绝加载。
- 查询与目录按当前查看者裁剪指标、数据集、公开维度、时间源与下钻能力。敏感性按指标依赖图向上传递，任一组成指标不可见则复合指标不可见。
- `query.org_filter` 是查询定义中的组织范围。服务端将其与查看者的 `orgScope` 取交集，再按各数据集的组织映射裁剪。运行与报告保存该条件，重放时使用当前查看者权限。
- `policies.yml` 的行级安全（`row_level`）同时支持主组织范围（`org_scope`）与部门树路径（`department_tree`），并允许按数据集覆盖映射。缺乏部门路径的事实表可显式声明 `department_path_column: null`，该事实无法服务仅按部门树授权的请求。
- 控制台目录与 MCP `search_catalog` 只投影授权后的公开成员；对外错误使用统一结构化错误（MCP 返回 `isError: true`），未预期异常详情只记服务端日志。

## 3. 可行性与执行不变量

- `validateQueryFeasibility` 位于浏览器安全的 `@pa/semantic` 包，在工作台编辑期与服务端编译前执行完全一致的校验（含 `completeGroupingDimensions` 自动层级补全、不兼容维度、占比层级冲突、时间粒度与跨年约束、计算列循环引用、`having`/`sort` 合法性）。
- 依赖实际结果行数的上限在执行期校验（交互查询上限 `2_000` 行，CSV 导出上限 `50_000` 行），超限抛出 `LimitExceededError`。
- 每个物理子查询（leg）只扫描单份 Parquet，独立应用数据集行级权限、叶子指标条件、全局与列级筛选及解析后的时间扫描区间；跨事实公式按 `(bucket_idx, 分组键, _gid)` 对齐各 leg 聚合结果并逐层求值。
- `percent_of_total` 在同一查询计划内对齐细粒度分子与移除 `over_dimension` 后重算的粗粒度分母。`calc` 在结果行内计算，操作数接受结果列键或有限数值 `{"literal":100}`，至少引用一列。
- `having` 仅筛选明细行，判空与数值比较均排除受保护单元格。多维指标 Top-N 按目标维度与已分组的祖先层级重算指标，并保留入选分组的细分。
- 总计行（`GROUPING SETS`）、比率、Top-N 与最小样本保护均由 DuckDB 按正式指标节点重算，不对可见行求和或对已算比率求平均；聚合缓存键包含快照指纹、角色、组织范围、组织筛选、敏感域与规范化查询，确保不同快照与查看者之间完全隔离。

## 4. 受控构成记录与跨期组合列

- **受控构成记录**：实名与人员识别字段必须声明 `internal: true`，且禁止被公开维度或组织范围引用。可下钻叶子指标仅限计数类聚合（`count` / `count_distinct`，且去重列须与 `record_set.entity_key` 一致），复合指标通过 `drilldown.from`（如 `numerator` 或 `value`）委托底层记录集。`projectRecords` 要求具备 `restricted_detail`（或管理员）及对应域授权，绑定目标快照指纹，先校验单元格在完整查询结果中可见且非空（含最小样本隐藏校验），再按数据集行级权限、筛选条件与精确单元格坐标（或获准总计的 `summary: true`）分页投影；`count_distinct` 按 `entity_key` 与 `default_order` 取唯一代表行。明细记录禁止用于普通分组、缓存或持久化。
- **跨期与局部筛选组合列**：各 `metric` 列可独立指定固定期间 `time` 或局部 `filters`，编译时拆为独立 leg 按标准分组键（及关联 `entity_label` 展示列）对齐；每列独立执行正式聚合、时间解析与最小样本保护，严格区分空值与真实零。
