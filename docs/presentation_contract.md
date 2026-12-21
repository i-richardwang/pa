# 结果呈现合同

`CrystalBoxPayload` 承载一次运行的列、单元格、观察点、口径、治理信息及可选对比。控制台与 MCP App 共用 [result-view](../packages/result-view/src)。界面只呈现服务端授权的数据，不能从隐藏值、空值或差值反推人数。

## 选择图形

| 结果语义 | 呈现 |
| --- | --- |
| 单点汇总 | KPI 与可用的对比徽标 |
| 时间序列 | 趋势图，参照期使用虚线。不同量纲可采用双轴组合 |
| 分类比较 | 并列柱或以零为中心的发散差值条 |
| 二维交叉 | 带行列标题和数值的热力矩阵 |
| 无法可靠绘图或用户切换 | 结果表 |

度量单位、精度和对比语义来自结果元数据。无数据、受保护而隐藏、不可比与真实零值必须区分。颜色之外保留文字、标记或线型提示。查看口径时可核对计算公式、范围、有效水位及版本信息。

## 组件与交互

`CrystalBoxCard` 组合 CardHeader、CardControls、ChartStage、KpiStage、MatrixStage 和 TableStage。图形编译是从结果到场景的纯函数。重算、基线对比、导出、复制与明细下钻由宿主通过 [CardHost](../packages/result-view/src/card_host.ts) 提供，卡片不直接访问网络或剪贴板，宿主未提供的能力不显示入口。ComparisonView 展示参照结果，CaliberDrawer 展开口径，CardPopup 提供放大阅读。看板瓦片只保留一处标题和外框。

调整时间、分组、筛选、排序或对比通过服务端重算。控制台可向 AI 助手交接运行引用，由服务端验证。MCP App 的卡片凭证仅随宿主元数据下发，重算、基线对比和 CSV 导出都检查凭证。实名下钻仅在控制台启用，不能通过分享或导出传递。

共享色值维护在 `tokens.css` 与 `design_tokens.ts`。深色模式沿用同一语义角色，弹层使用 `.pa-popup-surface`。
