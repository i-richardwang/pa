# 声明式语义包

`package.yml` 绑定时间源、锚点事实表、组织权限维度与业务分类。`datasets/_shared.yml` 中的模板通过 `extends` 复用维度与层级。每个数据集独立绑定 Parquet、时间列和可选记录集。

叶子指标固定在一张宽事实表上聚合。跨事实指标引用成员 ID，每个组件须先按本表的授权范围、时间和维度聚合，才能按稳定键对齐并求值。公式支持度量的显式缺失策略、可用性守卫和最小样本保护。比率总计使用总计层的分子与分母重算。

包内组织范围声明与部门树可并存。`policies.yml` 的行级映射支持按数据集覆盖组织维度。缺乏部门路径的事实可显式声明 `department_path_column: null`，该事实无法服务仅按部门树授权的请求。

可执行合同在 [package_schema.ts](../packages/semantic/src/package_schema.ts)。[Demo](../demo/package.yml) 展示了跨事实编制缺口、滚动离职率和离散调研期次。
