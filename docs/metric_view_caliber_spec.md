# PA Next · Metric × View × CaliberCard 架构规格（Step 1）

> **目标**：在不破坏 `@pa/kernel` v3.6 任何形式化安全与治理不变量的前提下，重构内核之上的语义本体与口径表达层，彻底解决“多指标大礼包破坏单一真源（SSOT）”与“执行计划机翻式透明口径不可读”两大根本产品问题。

---

## 一、三层正交产品本体（零二等公民、全生命周期对称）

PA Next 的全部资产收敛为 **3 个正交对象**，且三者共享对称的 `个人 / 团队共享 / 官方` 生命周期：

| 层级 | 对象 | 职责 | 构成 | 生命周期 |
|---|---|---|---|---|
| **1** | **指标（Metric / `AnalysisUnit`）** | **怎么算**（唯一真源 SSOT） | 1 张 `@pa/kernel` 强类型计算图，代表 1 个业务原子量；复合指标通过 `op: call` 引用基础指标，不引入 `component` 等二等公民 | `draft`（草稿）· `derived`（官方派生）· `certified`（官方认证） |
| **2** | **视图（View / `ViewSpec`）** | **怎么看**（消费与分析投影） | `[1..N 个 Metric 引用]` × `[group_by]` × `[filters]` × `[clock]` × `[presentation]` × `[三图钉]` | `personal`（个人）· `shared`（团队共享）· `official`（官方预设） |
| **3** | **看板（Board）** | **怎么汇报**（多视图叙事页） | 编排多个 `View` 与文本说明，支持动态经营看板一键封存为定稿汇报 | `private` · `shared` · `official` |

### 核心边界铁律
1. **改「怎么看」不破坏认证身份**：单选官方指标、自由组合多个官方指标、按组织或标准维度切片筛选、切换分组维度与观察趋势，均属于操作 **`View`**；只要引用的全部指标为 `certified`，整张结果仍保持 **🟢 `certified`（官方认证）**。
2. **改「怎么算」显式进入派生/探索**：修改指标内部的分子、分母、排除规则或跨事件追踪逻辑，属于操作 **`Metric`**（`fork` / `compose`），输出 **🔵 `derived`（附带精准中文 Diff）** 或 **🟣 `draft`**。
3. **单一执行管道**：任意 `View` 在执行前都机械编译为同一张 `@pa/kernel` `AnalysisUnit`，100% 经过唯一 `typeCheck`、`compileGraph` 与 `executeUnit`，绝不引入第二套计算引擎或绕过任何治理公理。

---

## 二、Milestone 1.1 · `@pa/kernel` 核心本体、组合器与读者口径编译器

### 2.1 Metric 本体元数据（`ir.ts` / `hybrid.ts` / `type_checker.ts` / `lifecycle.ts`）
在 `AnalysisUnit` 与 `HybridUnit` 上新增两个可选一等字段（零破坏向后兼容）：
- `domain?: string`：所属业务域中文名（非空去空白字符串，最长 60 字符，如 `人员规模`、`人员流动`、`编制计划`、`组织氛围`）。纯描述元数据，不引起 `logicClosure` 逻辑摘要漂移。
- `primary_measure?: string`：主输出指标列名（须符合 `USER_IDENT_RE`）。参与 `logicClosure` 输出契约。

**静态校验规则（`type_checker.ts`）**：
- 若 `unit.primary_measure` 存在，最终输出关系 `output.type.columns` 中**必须**包含该列且其 `role === "measure"`；否则静态报错 `GRAPH_INVALID`。
- `compileHybridUnit`、`formatHybridUnit`、`parseUnit`、`unfold`、`fork`、`crystallize` 全链路无损保留 `domain` 与 `primary_measure`。

---

### 2.2 Cohort 层 `full_join`（`ir.ts` / `hybrid.ts` / `check_relations.ts` / `compiler.ts` / `grain.ts`）
为无损对齐多个独立指标（保留单边缺失分组并正确对齐 `NULL` 分组），在 `JoinNode.join_type` 新增 `"full"`（Hybrid 对应 `op: "full_join"`）：

1. **严格单向膜隔离（零安全回退）**：
   - `full_join` **仅允许在 Cohort 层使用**（`L.layer === "cohort" && R.layer === "cohort"`）；若任一侧位于 `Entity` 层，静态拒绝并抛出 `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`。
   - `full_join` 禁止携带 `horizon_guard`（静态报错 `GRAPH_INVALID`）。
   - 关联键仍须通过 `checkKeys`、禁止跨实体窗口列、禁止两不同组织归属未声明 `org_attribution`。
2. **NULL 安全对齐与对称时钟展开（`compiler.ts`）**：
   - 每个关联键 `{ left, right }` 使用 `l."left" IS NOT DISTINCT FROM r."right"` 匹配，输出列投影为 `coalesce(l."left", r."right") AS "left"`。
   - 时钟对齐：
     - 若双侧均 `clocked`：关联条件追加 `l.__clock_point = r.__clock_point`，输出投影为 `coalesce(l.__clock_point, r.__clock_point) AS __clock_point` 与 `coalesce(l.__clock_label, r.__clock_label) AS __clock_label`。
     - 若仅单侧 `clocked`：在 `FULL OUTER JOIN` 前将未带时钟一侧对称 `CROSS JOIN __clock_points`（`cross_left` / `cross_right`），再按 `__clock_point` 等值对齐。
3. **列类型、唯一键与 k-匿名闭环（`check_relations.ts` / `grain.ts`）**：
   - 双侧非关联键列的 `nullable` 均置为 `true`；关联键列 `nullable = l.nullable || r.nullable`，`sensitivity = union(l.sensitivity, r.sensitivity)`，`public_group_key = l.public_group_key && r.public_group_key`；若双侧 `ordered_values` 一致或仅单侧声明则保留。
   - 双侧全部 `suppression_flags` 均原样透传（冲突时按既有 `flagTo` 重命名），`row_suppression_flags = []`（一侧未命中绝不误伤另一侧展示；列级遮蔽由 `executor.ts:gate` 保持安全：真实 `TRUE` 标记遮蔽，未命中 `NULL` 标记仅阻止伪造非空值）。
   - `k_anonymity = Math.max(l.k_anonymity, r.k_anonymity)`，`from_anonymous = l.from_anonymous || r.from_anonymous`，`drill_source = undefined`（多指标合并后对下钻 fail-closed）。
   - `unique_keys`：仅当左关联键是 `L` 的唯一键、右关联键是 `R` 的唯一键、且所有关联键满足 `exactPair` 时，保留左关联键为输出唯一键；否则 `unique_keys = []` 且无证明存量列降级为 `UNSUMMABLE_STOCK`。

---

### 2.3 编译器 CTE 公共子表达式复用（Hash-Consing CSE，`compiler.ts`）
当一个 `View` 同时组合多个共享上游扫描或共同子指标（如多个 YTD 比率共享同一 `ytd_monthly_average_headcount` 与同一张离职表扫描）时，必须在 SQL 编译期消除重复扫描：

- **实现契约**：
  - 在 `GraphCompiler.withClause` 按拓扑序逐节点编译时，维护 `aliasMap: Map<string, string>`（重复节点 ID → 先前等价规范节点 ID）与 `emitted: Map<string, string>`（规范签名 → 规范节点 ID）。
  - 消除纯直通 `call_alias` 与恒等 `select` 包装 CTE，避免调用链产生多余空壳层。
  - `latest_on_or_before` 的日期锚点子查询抽为无行级数据的共享 helper CTE（`__latest_N`），同源同波次同过滤且分组一致的多条 `survey_summarize` 指标融合为单次扫描与单 CTE 聚合遮蔽（`__survey_N`），答卷明细依然绝不离开汇总 CTE。
  - 所有输入 CTE 引用均先通过 `aliasMap` 重写到规范 ID。
  - 每个候选节点先在独立临时 `LocalBuilder` 中编译，将参数占位符写成唯一哨兵（如 `\u0000P0\u0000`）并记录 `localParams: Scalar[]`，彻底免疫任何字面量冲突。
  - **严格排除**：`transform_plugin` 节点与带 `horizon_guard` 的节点不参与去重（保留精确 `node_id` 供 `plugin_stages` / `censor_probes` 引用）。
  - 规范签名 = `JSON.stringify([localSql, localParams])`（注意：`salt` 参数使用独立哨兵，确保同次执行内一致而不同常量参数区分开）。
  - 命中 `emitted` 时直接登记 `aliasMap.set(nodeId, canonicalId)` 并跳过生成 CTE；未命中时把 `localParams` 顺次绑定到外层 `Builder`、替换占位哨兵并输出 CTE。
  - 主查询最终 `FROM` 目标及 `resolveOutputOrder` 透明解析 `aliasMap`。
- **可测保证**：组合 4 个共享同一分母子指标的原子指标，编译产出的 `WITH` 子句中底层事实扫描 CTE 与分母聚合 CTE 均严格只出现 **1 次**，且查询结果与未去重版本逐单元格 0 偏差。

---

### 2.4 `ViewSpec` 协议与 `composeView` 编译器（`packages/kernel/src/view.ts`）

```ts
export interface ViewMetricRef {
  unit_id: string;
  version?: string;
  /** 可选：指标输出列名重命名（避免多指标列名冲突或自定义列键）。 */
  as?: string;
  /** 可选：传给该指标的额外参数（不包含 group_by，group_by 由 ViewSpec 统一管理）。 */
  params?: Record<string, unknown>;
}

export type ViewFilter =
  | { column: string; op: "eq" | "neq"; value: Scalar }
  | { column: string; op: "in"; values: Scalar[] };

export interface ViewPresentation {
  default_view?: "auto" | "chart" | "table" | "kpi";
}

export interface ViewSpec {
  id: string;
  title: string;
  description?: string;
  domain?: string;
  space: "personal" | "shared" | "official";
  /** 1..N 个指标引用；至少 1 项。 */
  metrics: ViewMetricRef[];
  /** 统一分组维度；传入空数组表示整体标量。 */
  group_by?: string[];
  /** 声明式维度切片筛选；全部经内核静态类型、封闭枚举与强匿名反差分校验。 */
  filters?: ViewFilter[];
  /** 可选默认观察时钟（官方预设视图或保存视图用）。 */
  clock?: ClockSpec;
  presentation?: ViewPresentation;
}
```

**`composeView({ view, registry, catalog })` 编译规则**：
1. **单指标零包装快速路径**：当 `view.metrics.length === 1`、无 `filters`、且无 `as` 重命名时，直接返回目标指标单元本身（若 `view.group_by !== undefined`，映射到该指标唯一声明的 `dimensions` 参数；若该指标未声明 `dimensions` 参数且 `view.group_by` 非空则 `PARAM_INVALID`）。此路径完整保留原有 `can_drilldown`、`diff` 与 `trust_badge`。
2. **多指标或带筛选组合路径**：
   - 逐项解析 `registry.resolve(ref.unit_id, ref.version)`（缺失报 `REFERENCE_UNKNOWN`）。
   - **信任徽章推导**：任一引用为 `draft` → `draft`；否则任一引用为 `derived` → `derived`；全部为 `certified` → **`certified`**。
   - **筛选条件注入（fail-closed，零安全绕过）**：
     - 将每条 `ViewFilter` 转为标准 `Expr`（`eq` / `neq` / `in_set`）。
     - 对每个被引用指标展开其计算图：
       - 若某源为 `survey_summarize`：列存在则合入 `survey_summarize.where`（强制走强匿名 `STRICT_ANONYMOUS_FILTER_FORBIDDEN` 与 `DOMAIN_VIOLATION` 校验）；
       - 若某源为普通 `scan`（跳过全局 `entity_survival`）：列存在则紧接 `scan` 后插入 `filter` 节点；
       - **占比分母防错保护**：若某指标内存在固定 `group_by: []` 的全局总计子调用分支（用于计算占比分母），且筛选列 `col` 属于当前 `view.group_by`，则该 `col` 筛选不注入该固定 `group_by: []` 分支，而是在该指标 Cohort 输出后过滤，防止把分组占比错算为 100%；
       - 若某指标的所有数据来源都不包含筛选列 `col`，静态失败关闭并报 `REFERENCE_UNKNOWN`（明确指明哪个指标不支持按该字段筛选）。
   - **单指标投影与重命名**：
     - 对多指标视图，每个指标分支只抽取 `[...effectiveGroupBy, ...measureCols]`：若目标指标声明了 `primary_measure`，仅取该主指标列（保证组合结果清爽不夹带冗余辅助列）；若未声明 `primary_measure`，取该指标输出中全部 `role === "measure"` 列。
     - 若 `ref.as` 指定，将主指标列重命名为 `ref.as`；若多指标间存在未消歧的同名指标列，报错 `COLUMN_CONFLICT` 并提示使用 `as`。
   - **无损对齐**：
     - 使用 Cohort 层 `full_join` 依次对齐 `m_0 .. m_{k-1}`（关联键为 `effectiveGroupBy`；若各指标存在不同 `org_context`，显式声明 `org_attribution: { mode: "left" }`，同时将全部指标的 `org_context` 记入元数据供口径卡明示）。
     - 末步 `select` 按 `[...effectiveGroupBy, ...metrics顺序的输出列]` 精准定序输出。
   - 产出结果包含：`unit`（标准可执行 `AnalysisUnit`）、`params`、`trust_badge`、`view_spec`、`metric_contexts`（供口径卡使用）。

---

### 2.5 三层读者口径编译器（`packages/kernel/src/caliber.ts`、`caliber_text.ts` & `types.ts`）

`caliber.ts` 从 `CheckedGraph` 产出结构化口径（公式项树、时间窗、筛选阶段、追踪与门控），`caliber_text.ts` 以读者语态渲染为下述 `CaliberCard`；实体称谓来自目录顶层可选的 `entity_labels`。

在 `NarrativeReport` 中新增结构化字段 `caliber: CaliberCard`（继续保留 `steps: string[]` 作为深层折叠的专家审计轨迹）：

```ts
export interface CaliberFormulaRef {
  unit_id: string;
  version: string;
  title: string;
  status: "certified" | "derived" | "draft";
  /** 该被引用指标的一句话人话公式摘要。 */
  summary: string;
  /** 基础被引用指标的数据源、业务时间窗与组织归属口径。 */
  source?: string;
  time_window?: string;
  org_context?: string;
  /** 递归子引用，供前端点击胶囊逐层展开。 */
  children?: CaliberFormulaRef[];
}

export interface CaliberMetricItem {
  key: string;
  title: string;
  /** 面向读者的一行公式（不含 coalesce/left_join/select/去重计数/分母为0 等工程噪音）。 */
  formula: string;
  /** 叶指标自身的数据源与业务时间窗（复合指标由 refs 各自携带）。 */
  source?: string;
  time_window?: string;
  /** 当视图内不同指标组织归属口径不同时，标明该指标自身归属口径。 */
  org_context?: string;
  /** 本公式直接引用的子指标胶囊。 */
  refs: CaliberFormulaRef[];
}

export interface CaliberStage {
  /** 简洁阶段标签：如「圈定对象」「追踪对比」「汇总计算」。 */
  stage: string;
  detail: string;
}

export interface CaliberCard {
  /** 仅 derived 卡片存在：高亮呈现与官方口径的唯一差异。 */
  diff_highlight?: string;
  /** 面向读者的指标公式列表（默认不展开 op: call 内部步骤）。 */
  metrics: CaliberMetricItem[];
  /** 仅面向自由探索（draft）或含复杂实体追踪（attach_survival/dedupe/window）的分析，提炼 2–4 段高层人话步骤。 */
  exploration_stages?: CaliberStage[];
  /** 全图扫描源的默认纳入规则自动去重合并后的人话范围。 */
  scope: string[];
  /** 视图或显式筛选条件。 */
  filters: string[];
  /** 一句话时间与组织归属口径（多口径差异时合并清晰列出）。 */
  time_and_org: string;
  /** 仅在真正影响读者数字时出现的治理提醒（RLS 裁剪、小样本隐藏、右删失排除、强匿名约束）；常规假名化与去实名列不刷屏。 */
  notices: string[];
  /** 数据源水位摘要。 */
  watermarks: { source: string; through: string }[];
}
```

**编译器的核心人话规则（100% 确定性编译，零业务硬编码词）**：
1. **停止内联 `op: call`**：计算顶层 `metrics[].formula` 时，按原始未展开的 `unit.nodes` 追踪每个输出指标的直接表达式；遇到 `op: call` 节点时，以 `「被调用指标标题」` 显示在公式中，并把被调用指标的子摘要递归放入 `refs`。
2. **消除工程语法噪音**：
   - `coalesce(x, 0)` 在公式中渲染为 `x`（或 `x（空记为 0）`，不再出现 `依次取首个非空值`）；
   - `safe_div(a, b)` 渲染为 `a ÷ b`；
   - `CASE WHEN base IS NOT NULL THEN expr ELSE NULL END` 渲染为 `expr（无有效基数时为空）`；
   - 通用规则美化 `default_predicate`：对 `「是否属于X」= “是”` → `X`，`「是否属于X」= “否”` → `不含 X`，`「X」= true` → `X`，`「X」= false` → `非 X`，多源完全相同的纳入规则自动去重为一条。
3. **信号优先的 `notices`**：
   - **禁止出现**：`查看者拥有全部组织权限`、`个人标识已在读取边界做会话级不可逆假名化`、`实名字段已按权限移除`（全部留给深层专家 `steps`）；
   - **必须出现**（仅当触发时）：组织/部门权限裁剪范围、隐藏单元格数与阈值 `k`、非公开维度小样本整行不展示提示、右删失排除样本数、强匿名调研保护说明。

---

## 三、Milestone 1.2 · 服务端、校验器、`demo/` 原子示范包与 `CrystalBoxCard` 口径卡

1. **语义包原生支持 `views/`（`catalog_loader.ts` / `kernel_package_validator.ts`）**：
   - `packageFiles` 新增 `views: string[]`（扫描 `views/*.{yml,yaml,json}`），纳入 `publicationCacheKey`。
   - `KernelPackage` 新增 `views: ViewSpec[]`。
   - `validate-package` 全面校验包内官方预设视图（解析 `space === "official"`、校验全部引用指标存在、执行 `composeView` + `typeCheck`；带 `--data-dir` 时在真实 DuckDB 上实际执行每个视图并校验其可选 `assertions` / `invariants`）。
2. **服务端统一 `View` 运行时与持久化（`0012_view_specs.sql` / `store.ts` / `service.ts` / `tools.ts` / `boards.ts`）**：
   - 新增增量迁移 [0012_view_specs.sql](../server/src/storage/migrations/0012_view_specs.sql)，为 `kernel_run` 与 `kernel_artifact` 增加 `view_spec_json TEXT`（不修改 `0001`–`0011`）。
   - `analyze` 扩展第四种模式 `mode: "view"`：
     - 传 `view_id`：运行包内官方预设视图或当前用户可见的已保存视图（支持临时覆写 `clock` / `group_by` / `filters`）；
     - 或即时传 `metrics: ViewMetricRef[], group_by?, filters?, clock, title?`：零重复动态组合任意多个官方指标并直接产出 **🟢 `certified`** 卡片。
   - `discover_workspace`：
     - `certified_units` 新增返回 `domain`、`primary_measure`；
     - 新增返回 `official_views`（按当前查看者权限自动过滤，若视图引用的任一指标对查看者不可见则隐藏该视图，绝不泄露受限指标存在性）。
   - `manage_artifacts`（save / run / check_drift）与 `KernelBoardService`：完整支持保存与重放 `view_spec_json`（多指标视图的三图钉、逻辑摘要漂移检查、版本对比与一键升级全部天然闭合）。
   - `rerun_card`：支持在 `mode: "view"` 卡片上覆写 `clock`、`params`、`group_by`、`filters`。
3. **公开 `demo/` 重塑为原子指标 + 官方预设视图示范包**：
   - `demo/units/` 全部升级为带 `domain` 与 `primary_measure` 的单一真源原子指标（彻底拆分 `monthly_workforce_flow`、`ytd_total_turnover`、`headcount_plan_gap`、`q12_engagement_favorability`、`workforce_structure_by_level`、`org_health_snapshot` 中的多列大礼包）；
   - `demo/views/` 落地对应的官方预设视图（纯引用原子指标、零重复公式），且全量通过 `validate-package demo --data-dir data/demo_semantic_data`（Bun & Node 24 双运行时）、`bun run check` 与 `bun run test:e2e`。
4. **`CrystalBoxCard` 口径抽屉升级（`packages/result-view/src/components/CrystalBoxCard.tsx`）**：
   - 抽屉按钮更名为 **`口径说明`**；
   - 默认展示清爽的 **读者口径卡**（派生高亮 / 指标公式 + 可点击展开子指标胶囊 / 统计范围与筛选 / 时间与组织归属 / 仅必要治理提示）；
   - 原 `steps` 与 `hybrid_unit` JSON 配方合并收进底部默认折叠的 **`专家血缘与计算配方`**。

---

## 四、Milestone 1.3 · 私有真实适配重塑（在 `pa` 审验定型后推进 `pa-internal`）
- `build_semantic_data.py` 的 `snapshot_semantic_package` 同步原子快照 `views/`；
- 将 `pa-internal/semantic_package/units/` 重塑为干净的 5 域原子指标体系（含独立 `year_begin_top_performer_count` / `year_begin_high_potential_count`、`ytd_new_hire_rate` / `ytd_turnover_rate` / `ytd_voluntary_turnover_rate` / `ytd_involuntary_turnover_rate` 等）+ `semantic_package/views/*.yml` 官方预设视图；
- 保持双运行时 `validate-package`、`eval/run_eval.py` 108/108 零误差与 `eval/access_policy.py` 全绿。
