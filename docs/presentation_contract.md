# PA 呈现契约

结果呈现由语义层呈现意图（`PresentationIntent`）、作者视觉偏好（`VisualPreferences`）、服务端校验与回退（`resultPresentation`）及共享结果编译器（`compileView`）共同决定。服务端不替调用方猜测图型；声明图型无法如实表达数据时回退为表格并说明原因，或直接报错，绝不修改、二次聚合或截断数据。持久化与对象生命周期见 [`storage_model.md`](./storage_model.md)。

可执行合同与真源：

| 内容 | 真源 |
| --- | --- |
| 呈现意图、视觉偏好与通道分配 | [`packages/semantic/src/presentation.ts`](../packages/semantic/src/presentation.ts) |
| 服务端校验与回退 | [`server/src/core/result_presentation.ts`](../server/src/core/result_presentation.ts) |
| 视图编译、透视布局与热力色阶 | [`packages/result-view/src/compiler/index.ts`](../packages/result-view/src/compiler/index.ts)、[`table_layout.ts`](../packages/result-view/src/compiler/table_layout.ts)、[`table_shading.ts`](../packages/result-view/src/compiler/table_shading.ts) |
| 共享主题与设计令牌 | [`packages/result-view/src/tokens.css`](../packages/result-view/src/tokens.css)、[`design_tokens.ts`](../packages/result-view/src/design_tokens.ts) |

## 1. 关注点与可见性边界

- `SemanticQuery`（分析问题）与 `PresentationIntent`（`type`、`x`、`y`、`y2`、`groupBy`、`stack`、`columns`）对控制台与 MCP 客户端共同可见。
- `VisualPreferences`（`presentation.preferences`，含系列颜色与线柱形态 `series`、数值标签 `value_labels`、表格热力色阶 `table_shading`）仅面向控制台作者，MCP 入口通过 `stripVisualPreferences` 剥离输入与输出中的视觉偏好。
- 因此 MCP 执行查询或保存报告始终采用产品默认视觉偏好；控制台保存报告时将完整 `presentation`（意图与视觉偏好）随报告版本保存；切换图型、颜色、数值标签或热力色阶时浏览器直接基于已有 `QueryResult` 重编，卡片内的临时调整仅在当前卡片生效。

## 2. 图型与通道约束

| 图型 | 主轴 | 拆分 | 数值通道 | 期间与上限 |
| --- | --- | --- | --- | --- |
| `kpi` | 无 | 无 | 指标（不含非锁定业务维度） | 至多 8 个指标，读取整段合计或单行结果 |
| `line` | 时间 | 至多 1 维度 | 主/副 Y 轴（每轴 1 种量纲） | 须多期间，至多 5 条系列 |
| `bar` | 1 维度 | 至多 1 维度（可选 `stack`） | 主/副 Y 轴（每轴 1 种量纲） | 单期间；纵柱至多 30 项，横条至多 50 项 |
| `pie` | 1 维度 | 无 | 1 个可加总非负指标 | 单期间、总和大于 0、至多 12 个扇区 |
| `table` | 声明的列轴 `columns` | — | 其余维度放行上 | 至多 240 个叶子列 |

- 非锁定的查询分组维度必须全部绑定到通道，否则同一坐标出现多行时该图型不可用；未绘制指标不影响数据正确性。
- 使用拆分维度 `groupBy` 时只能绘制一个指标，且禁用副轴 `y2` 与按指标覆盖系列样式；主/副轴指标不重复，单图最多两种量纲（`integer` 与 `decimal` 归入同一数值量纲，`percent` 与 `percentage_point` 各自独立）；线/柱形态属于视觉偏好，不改变主副轴归属。
- 单指标无拆分且主期间与对照期间等长时，折线图按期次叠加对照线以便直接比较。
- 可选图型（`availableChartTypes`）、默认通道绑定与编辑器通道选项共享同一套 `assignChannels` 计算。超出可读阈值时回退为表格并附 `presentation_fallback` 提示；表格叶子列超过 `PRESENTATION_LIMITS.maxTableLeafColumns`（240）时拒绝渲染并返回 `resource_limit`。
- 编译产物通过 `buildStructureTitle` 生成 `structure_title`，存在作者标题时优先作者标题，前端组件不自行拼装标题。

## 3. 表格布局与视觉偏好

- `presentation.columns` 按序声明列轴（`time`、`metrics` 或本次查询的业务维度），其余维度放行上；单期间查询中的 `time` 静默忽略，重复轴或未知维度报错并回退长表；显式 `columns: []` 强制输出长表。编辑器仅在用户主动调整布局时写入 `columns`。
- 省略 `columns` 时：多期间且含业务维度默认以维度为行、`["metrics", "time"]` 为列；无业务维度且为跨年按月查询时默认月份放行、`["metrics", "year"]` 放列；其余情况为长表。
- 开启总计（`summary: "grand_total"`）时业务维度不能留在列轴，仅允许 `time` 与 `metrics`，开启操作须同步移出冲突维度。列角色统一读取 `column.role`。
- 交叉表叶子列携带完整 `headerPath`，按稳定结构键与相邻列共同前缀合并多级表头（不按显示文案合并）；同坐标多行时布局失败并明确回退长表；宽表横向滚动展示，不删减列。
- **热力色阶**（`table_shading`）仅用于 `table`，支持单色十六进制或内置发散色带（`traffic_lights`、`red_blue`、`viridis`、`magma`），按指标独立计算范围且 `summary_rows` 不参与也不着色，自定义 `thresholds` 须满足 `min <= mid <= max`。
- **数值标签**（`value_labels`）仅用于 `line`/`bar`（使用 `groupBy` 拆分时禁用 `"main"`），空间不足时可隐藏中间标签但保留末点标签。

## 4. 前端零计算与下钻边界

- 前端与卡片不做指标运算；总计行（`summary_rows`）、占比列（`percent_of_total`）、计算列（`calc`）、Top-N、整段合计及比较差值（`result.totals`）和最小样本隐藏掩码（`suppressed_cells`）均由引擎计算并返回。
- 单元格是否允许下钻明细由服务端按指标记录集绑定与当前查看者权限输出 `drilldown_available`；计算列、占比列、空值与受保护单元格不可下钻。发起下钻时，服务端绑定快照指纹、按当前查看者权限重放查询定义并校验完整单元格坐标。
