# 时间合同

查询桶定位结果行，指标窗口确定单元格代表的期间。固定列可独立选择日历期间或观测期次。占用同一结果行的指标可能代表不同的月份，指标卡、固定列导出和构成记录各自显示对应期间。

例如，查询三月底的预累计人数时，汇总与明细都读取三月发布的切片，期间标签显示一月至三月。三月切片尚未发布时，取值为空。

可执行合同见 [时间选择](../packages/semantic/src/time_contract.ts)、[查询列](../packages/semantic/src/query_ir.ts)、[语义包校验](../packages/semantic/src/package_schema.ts)和[查询期间解析](../server/src/engine/time_plan.ts)。
