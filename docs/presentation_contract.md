# PA 呈现契约

呈现意图选择图型与通道，视觉偏好控制作者样式。守卫在图型无法如实呈现结果时说明回退原因。呈现层保留查询结果的行与单元格口径。持久化与对象生命周期见 [应用存储](./storage_model.md)。

可执行合同与真源：

| 内容 | 真源 |
| --- | --- |
| 呈现意图、视觉偏好、通道分配与回退守卫 | [`packages/semantic/src/presentation.ts`](../packages/semantic/src/presentation.ts) |
| 视图编译、透视布局与热力色阶 | [`packages/result-view/src/compiler/index.ts`](../packages/result-view/src/compiler/index.ts)、[`table_layout.ts`](../packages/result-view/src/compiler/table_layout.ts)、[`table_shading.ts`](../packages/result-view/src/compiler/table_shading.ts) |
| 共享主题与设计令牌 | [`packages/result-view/src/tokens.css`](../packages/result-view/src/tokens.css)、[`design_tokens.ts`](../packages/result-view/src/design_tokens.ts) |

## 1. 关注点与可见性边界

- `SemanticQuery`（分析问题）与 `PresentationIntent`（`type`、`x`、`y`、`y2`、`groupBy`、`stack`、`columns`）对控制台与 MCP 客户端共同可见。
- 控制台作者可随报告版本保存 `presentation.preferences`。MCP 的模型侧合同仅接收和返回呈现意图。报告引用现有运行时可继承该运行的呈现设置。
- 切换图型或作者样式时，浏览器基于已有 `QueryResult` 重编。卡片内的临时调整仅在当前卡片生效。

## 2. 图型与通道约束

| 图型 | 主轴 | 拆分 | 数值通道 | 期间 |
| --- | --- | --- | --- | --- |
| `kpi` | 无 | 无 | 指标 | 整段合计或无活动业务维度的单行结果 |
| `line` | 时间 | 至多 1 维度 | 主/副 Y 轴（每轴 1 种量纲） | 多期间 |
| `bar` | 1 维度 | 至多 1 维度（可选 `stack`） | 主/副 Y 轴（每轴 1 种量纲） | 单期间 |
| `pie` | 1 维度 | 无 | 1 个可加总非负指标，总和大于 0 | 单期间 |
| `table` | 声明的列轴 `columns` | — | 其余维度放行上 | 单期间或多期间 |

- 图表通道排除已锁定或结果恒定的维度，其余分组维度须全部绑定。指标的配套占比默认随主指标出现在读数中，显式选择后可单独绑定通道。
- `groupBy` 拆分仅允许一个指标，且禁用副轴 `y2` 与系列样式覆盖。堆叠柱图仅允许可加总指标和单轴。柱图使用副轴或实际绘制的系列包含折线时采用纵向布局。
- 单指标无拆分的时序折线仅在 `metadata.comparison_pairs` 提供完整的一一配对时叠加对照序列。各系列显示实际期间，逐点读数读取服务端差值。无完整配对时按实际时间顺序绘制。
- 图型与透视表的可读上限统一定义在 `PRESENTATION_LIMITS`。服务端守卫可为超限透视降级到长表，编译器对无法布局的超宽透视返回 `resource_limit`。
- 编译产物通过 `buildStructureTitle` 生成 `structure_title`，存在作者标题时优先作者标题，前端组件不自行拼装标题。

## 3. 表格布局与视觉偏好

- `presentation.columns` 按序声明列轴，其余维度放行上。单期间查询省略 `time` 轴，显式 `columns: []` 使用长表。服务端拒绝重复轴或未知维度。
- 省略 `columns` 时，多期间且含业务维度的结果按维度放行、按期间桶放列。无业务维度且月份跨年、唯一且无实际观测期次时，月份放行、年份放列。其余有配对的多期间结果按期间桶放列，保留同月的主桶、对照桶和差值列。其他结果使用长表。
- 开启总计（`summary: "grand_total"`）时业务维度不能留在列轴，仅允许 `time` 与 `metrics`，开启操作须同步移出冲突维度。列角色统一读取 `column.role`。
- 交叉表叶子列携带完整 `headerPath`，按稳定结构键与相邻列共同前缀合并多级表头（不按显示文案合并）；同坐标多行时布局失败并明确回退长表；宽表横向滚动展示，不删减列。
- 时间在列轴的交叉表在配对主期间旁展示差值叶子列，覆盖明细与总计并计入列数上限。差值列不可下钻，也不参与热力着色和色阶范围。
- **热力色阶**（`table_shading`）仅用于 `table`，按指标计算范围，范围和着色限于明细指标值。自定义 `thresholds` 须满足 `min <= mid <= max`。
- **数值标签**（`value_labels`）仅用于 `line`/`bar`（使用 `groupBy` 拆分时禁用 `"main"`），空间不足时可隐藏中间标签但保留末点标签。

## 4. 前端零计算与下钻边界

- 呈现层保留源结果中的真实零值，缺失坐标留空。引擎返回总计行（`summary_rows`）、占比列、计算列、Top-N、整段合计与整段比较（`result.totals`），以及最小样本隐藏掩码（`suppressed_cells`）。表格和点位读数按 `metadata.comparison_pairs` 读取 `comparison_deltas`，以 `summary`、`row` 和 `column` 定位源单元格并使用返回的格式和精度。
- 单元格是否允许下钻明细由服务端按指标记录集绑定与当前查看者权限输出 `drilldown_available`；计算列、占比列、空值与受保护单元格不可下钻。发起下钻时，服务端绑定快照指纹、按当前查看者权限重放查询定义并校验完整单元格坐标。
