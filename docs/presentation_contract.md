# 呈现合同

图表通道从查询结果已有的维度与指标列分配。分类轴和拆分通道须消化全部分组维度，避免同一坐标重复读数。双轴按量纲分配，饼图使用一个指标。表格保留完整分组与指标列。

视觉偏好属于浏览器本地状态。切换图型、颜色、数值标签或热力色阶只改变呈现。单元格的值、总计和匿名掩码来自引擎结果。

图型容量与分配见 [presentation.ts](../packages/semantic/src/presentation.ts)，共享主题见 [tokens.css](../packages/result-view/src/tokens.css)。
