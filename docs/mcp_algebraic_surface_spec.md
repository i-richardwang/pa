# PA Next · 代数正交 MCP 工具面架构规格（5+1 原语）

> **目标**：以与 `@pa/kernel` v3.6「两层单向膜」和 `Metric × View × Board` 产品本体同等的第一性原理标准，彻底重构提供给外部 MCP Agent（`/mcp`）与内置 Web Agent（`/api/agent/stream`）的唯一工具膜（`KernelToolSurface`），消除概念重叠、上下文灌胃爆炸、盲打补丁与跨界断点，同时 100% 保持既有安全与对称公理。

---

## 一、四条工具面设计公理

1. **编译与求值正交分离（`Metric` ∩ `View` = ∅）**：
   - `define_metric` 专司**编译期造口径（怎么算）**——纯静态编译、治理类型检查与结构 `diffUnits` 证明，产出与官方指标完全平权的一等 `metric_id`。
   - `query` 专司**运行期求值与呈现（怎么看 × 跟谁比）**——全系统唯一数据执行入口，对 🟢 官方 / 🔵 派生 / 🟣 草稿、官方视图、已存视图与历史 `run_id` 一视同仁，零模式分支、零互斥字段。
2. **全宇宙对比坍缩为单一非递归参照系（`query.compare_to`）**：
   - 同比（`yoy`）、环比（`mom`）、派生对比官方基线（`baseline`）、已存视图漂移对比（`latest`）、任意双 `run_id` 对比、以及同指标对照切片（`{ clock?, filters?, org_scope?, metrics? }`）全部统一为 `query.compare_to`，零心算、全过 k-匿名遮蔽。
3. **渐进式披露与高信噪比载荷**：
   - `catalog()` 无参只返回 **~2–4KB 轻量目录地图**（含业务术语别名匹配），彻底消灭 JSON+Markdown 双重序列化与冷启动 60KB–200KB 灌胃；
   - 字段 Schema、指标展开配方、看板详情、运行专家血缘与 Strict-Op Hybrid 语法公理手册只在需要时经 `catalog({ inspect, include_guide })` 按需拉取；
   - `query` 返回模型的是紧凑扁平表（`"<suppressed>"` 遮蔽哨兵）+ 精确 `overall_row` + 精炼人话 `caliber`（剥离 5KB `narrative.steps`）。
4. **动态最小权限 + P1 零特权对称 + PII 空气隔离**：
   - 工具清单按当前 `Principal` 角色动态生成（`modelToolsFor(principal)`）：非管理员完全看不到 `certify_metric`；
   - 外部 `/mcp` 与内置 Web Agent 对同一 `Principal` 看到的工具列表、Schema、指令、执行结果与报错 `disposition` 100% 一致；
   - `rerun_card` / `compare_baseline` / `list_dimension_values` / `export_csv` 保留为 `app-only`（须持 `_meta.widget_token`）服务卡片零 LLM 延迟交互；逐人实名 `inspect_records` 严格空气隔离在 Web 控制台 App RPC，永不注册到 `/mcp` 或模型上下文。

---

## 二、工具全景与零交集契约

| # | 工具名 | 可见性 / 角色 | 唯一职责 |
|---|---|---|---|
| 1 | `catalog` | `model`（全员） | 静态元数据浏览（地图 + 按需详情/展开配方/看板漂移/专家血缘/语法手册） |
| 2 | `lookup` | `model`（全员） | 受治理实体值域查询（组织层级树 + 维度合法候选值） |
| 3 | `define_metric` | `model`（全员） | 定义 🟣 草稿或基于 `based_on` 声明式派生 🔵 指标（纯静态编译 + 自动 `diffUnits`） |
| 4 | `query` | `model`（全员，绑定 `CRYSTAL_CARD_URI`） | 唯一运行、切片、Top N、趋势、对比（`compare_to`）与直出水晶盒卡片入口 |
| 5 | `save_view` | `model`（全员） | 按自然意图 `live`（动态追踪）/ `snapshot`（定格快照）保存或归档视图 |
| 6 | `board` | `model`（全员） | 创建看板、添视图或 Markdown 洞察（自动网格排版）、一键定稿封存或归档 |
| 7 | `certify_metric` | `model`（**仅 `admin` 动态可见**） | 将 `metric_id` 提参、补齐 `primary_measure`、过实测回归断言，发布为 🟢 官方指标 |
| App | `rerun_card` / `compare_baseline` / `list_dimension_values` / `export_csv` | `app`（需 `widget_token`） | MCP Widget 零 LLM 延迟确定性直算；筛选候选值只返回当前运行有权读取的安全列 |

---

## 三、Milestone 1 · `@pa/kernel` 内核正交增强

### 3.1 `ViewSpec` 一等 `sort` 与 `limit`（`packages/kernel/src/view.ts`）
- `ViewSpecSchema` 新增可选字段：
  - `sort?: OrderSpec[]`（复用 `ir.ts` 的 `OrderSpecSchema`，每项 `{ column, direction: "asc" | "desc" }`）
  - `limit?: number`（正整数 `1..200`）
- `composeView` 编译规则：
  - 当 `view.sort?.length || view.limit !== undefined` 时，在最终输出节点之后追加 Cohort 层 `sort_limit` 节点（在 k-匿名遮蔽之后执行，且 `compiler.ts` 已对所有 `ORDER BY` 强制 `NULLS LAST`，零侧信道风险；`checkSortLimit` 完整保留 `drill_source`）。
  - 若仅传 `limit` 未传 `sort`，默认按第一项指标列（优先 `primary_measure`）降序排序；若无度量列则按第一列升序。
  - 若 `sort` 引用了输出中不存在的列，静态报错 `REFERENCE_UNKNOWN`。
  - 单指标零包装快速路径仅在 `!filters.length && !as && !sort?.length && limit === undefined` 时生效；单指标仅带 `sort`/`limit` 时通过 `call` + `sort_limit`（或直接对未认证单图追加 `sort_limit`）保持公式卡清爽且保持 🟢 官方认证身份。

### 3.2 `ClockShorthand` 自然时钟解析与对比时钟偏移（`packages/kernel/src/temporal.ts`）
新增纯函数（浏览器安全，从 `@pa/kernel/protocol` 导出）：
- `ClockShorthandInput`: 支持以下自然写法及标准 `ClockSpec` 对象：
  - `"latest"` → `{ kind: "latest" }`
  - `"YYYY-MM"` / `"YYYY-MM-DD"` → `{ kind: "point", at }`
  - `"YYYY-MM..YYYY-MM"` → `{ kind: "range", from, to, grain: "month" }`
  - `"last_N_months"`（`1 <= N <= 60`）→ 相对尾随 N 月（返回 `{ kind: "relative", count: N, unit: "month" }` 中间态，由服务端结合 `latestWatermark` 解析为确定性 `series`）
  - `"last_N_years"`（`1 <= N <= 10`）→ 相对尾随 N 年
  - `string[]`（`["2025-11", "2026-11"]`）→ `{ kind: "series", points }`
  - 标准 `ClockSpec` JSON 对象（含 `week` / `quarter` / `year` range）
- `shiftComparisonClock(points: string[], kind: "yoy" | "mom"): ClockSpec`：
  - 对解析后的每个时点标签（`YYYY-MM` 或 `YYYY-MM-DD`）执行精确日历偏移（`yoy`: `-1 year`，`mom`: `-1 month`），月粒度保持 `YYYY-MM`，日粒度保持 `YYYY-MM-DD`；单点返回 `point`，多点返回 `series`。

### 3.3 按需探索指南与交棒提示升级（`packages/kernel/src/instructions.ts` & `protocol.ts`）
- 导出 `buildExploreGuide(): string`：精炼输出 Layer 1（Strict-Op Hybrid 13 算子语法、时间表达、3 种结构范式、以及用 `define_metric` + `based_on` 修改展开配方时**保留未改动步骤 `id`** 的指引，移除旧 8 补丁 `fork` 微语言）+ Layer 2（14 条内核公理与安全拒绝纪律）。
- 更新 `agentHandoffPrompt`（`protocol.ts`）：引导智能体使用 `query`（切片/趋势/对比）或 `define_metric` + `query`（改变计算结构），不再提及旧 `analyze` / `fork` / `compose`。

---

## 四、Milestone 2 · 服务端能力、5+1 工具膜、Agent 对称与 Widget

### 4.1 关键工程与安全不变量（逐项闭环）

1. **`define_metric` 零跨用户存在性泄露 + 不可变修订**：
   - `metric_id`（可选）：
     - 若未提供，或提供的新 slug 不属于当前用户已拥有的 `personal` 单元：服务端始终分配 `<slug>_<6hex>`（或 `m_<8hex>`），`version = "1"`——数学上杜绝跨用户 ID 碰撞与存在性侧信道，且永不污染 `certified` 空间；
     - 若提供的是当前用户已拥有的 `personal` `metric_id`：服务端自动递增修订版本号（`"2"`, `"3"`, ...），历史版本保持不可变，绝不破坏已保存视图与运行的 `logic_pin`。
   - 若提供 `based_on: { unit_id, version? }`：
     - 校验父单元为 `certified` 且对当前查看者可见（fail-closed）；
     - 编译 `steps`、固定内部 `call` 版本后运行 `diffUnits(parent, candidate, registry)`；
     - 若 `diff.entries.length === 0`，返回 `retry_with_fix` 提示直接用 `query` 引用官方指标，拒绝生成伪派生；
     - 否则标记 `status: "derived"` 与完整 `lineage`（`parent_id`, `parent_version`, `patch_summary`）。
   - 执行前静态运行 `typeCheck`（基于活治理策略、当前查看者与 `manifest` 水位，`clock: { kind: "latest" }`，`require_aggregated: true`）；失败不落库，返回带 `disposition` 的诊断。
   - 成功落库 `kernel_unit`（`space: "personal"`），审计 `action = "define_metric"`，返回 `{ metric_id, version, status, title, primary_measure, params, columns, caliber_preview, diff? }`。

2. **`query` 统一求值、对比对齐与防侧信道不变量**：
   - **纯 `from: <run_id>` 无任何覆写时**：直接走 `getCrystalPayload` 实时重验权限并返回，零重复 DuckDB 扫描。
   - **`from` 解析顺序**：官方预设视图 → 当前用户可见已存视图 → 当前用户未过期 `run_id`（继承其 `view_spec` 或单指标引用、`clock`、及视口 `org_filter`）。
   - **`org_scope` 权限铁律**：始终通过 `narrowPrincipal(principal, org_scope)` 与账号自身 `orgScope` 取交集，永不放大。
   - **`overall_row` 与 `limit` 互补披露守卫**：`computeOverallRow` 在 `composed` 路径剥离 `sort`/`limit` 以算真正全范围总计；同时当 `view.limit !== undefined && out.k_anonymity > 1` 时保守跳过 `overall_row`，彻底堵死借 `limit` 隐藏被遮蔽分组后的补集反推。
   - **`compare_to` 精准对齐（`server/src/kernel/comparison.ts`）**：
     - 统一返回 `{ kind, current_label, reference_label, formula: "current - reference", reference_run_id, reference_clock, diff?, deltas, overall_delta?, suppressed_delta_count }`；
     - 当 target 带 `limit` 时，reference 侧**不单独截断 `limit`**，而是全量对齐 target 中出现的分组键，避免两边 Top N 不一致导致大量缺失对比；
     - `"yoy"` / `"mom"`：按 `(dimension_keys, clock_index)` 对齐，天然支持单点与多月趋势同比/环比；
     - `"baseline"`：将视图内每个 `derived` 指标替换为父级 `certified` 指标（保留 `as` 与全部切片条件），附带结构 `diff`；
     - `"latest"`：要求 `from` 为已存视图，以 `pinned` 为 `reference`、以同解析时钟下 `latest`（口径+账本）为 `current`，`diff = latest - pinned` 与看板漂移对比完全一致；
     - `run_id`：必须先经 `getCrystalPayload` 实时权限/治理重验；
     - `{ clock?, filters?, org_scope?, metrics? }`：非递归单层覆写；当两侧各仅有 1 个数值度量列但列名不同时（如两个自定义人群指标），支持 1:1 度量配对对齐；
     - 任一侧被 k-匿名遮蔽的单元格不产出 delta 并计入 `suppressed_delta_count`。
   - **紧凑 Agent 载荷（`formatQueryForAgent`）**：
     - 行数据扁平化（普通值直出，遮蔽格输出 `"<suppressed>"`），包含 `overall_row`（若安全产出）；
     - 只返回 `caliber`（`CaliberCard`），剥离 `narrative.steps`（按需经 `catalog({ inspect: { run_id } })` 获取）；
     - 0 行结果 `empty_result_note` 显式引导调用 `lookup` 核对具体筛选列取值；
     - `_meta.payload` 继续携带完整 `CrystalBoxPayload` 给 MCP Widget 与 Web SSE。

3. **`catalog` 与 `lookup` 治理边界**：
   - `catalog({})` 在 Demo（7 源 / 31 指标 / 6 视图）下返回体积严格控制在 **< 8KB**（较原 54KB 压缩 ~85%+），包含按域索引的 `official_views`、`metrics`、`sources`、`saved_views`、`boards` 与匹配到的 `terms`（接入 `terms_service`）。
   - `catalog({ inspect: { metrics: [...], unfold: true } })` 经 `unfold` + `formatHybridUnit` 返回展开后带稳定节点 ID 的清晰 Hybrid 配方；仅对查看者可见的指标/源/视图/看板返回详情，不可见对象 fail-closed 报错不泄露存在性。
   - `lookup` 批量支持 `orgs`（经 `KernelOrgDirectory`，受账号组织授权裁剪）与 `dimensions`（经走单一 `@pa/kernel` 管道的 `listDimensionValues`，支持 `search` 过滤与 `limit` 上限）。

4. **`save_view`、`board`、`certify_metric` 与动态对称工具膜**：
   - `createKernelToolSurface({ kernel, boards, terms })` 暴露 `modelToolsFor(principal)`：非 `admin` 仅返回 6 个工具，仅 `admin` 额外获得 `certify_metric`；`/mcp` 与 `KernelAgentService` 均通过 `modelToolsFor(principal)` 保持 100% P1 对称。
   - `save_view` 默认自然意图 `intent: "live" | "snapshot"`（折叠高级 `advanced_pins`），支持 `action: "save" | "archive"`。
   - `board` 支持 `create` / `add_tile` / `freeze_report` / `archive`；传 `run_id` 自动按看板预设（`dashboard` → `live`、`report` → `snapshot`）保存视图并自动计算 12 列网格布局（支持 `width: "full" | "2/3" | "1/2" | "1/3" | "1/4"`，Agent 无需手算 `x/y/w/h`）。
   - `certify_metric` 支持 `metric_id`（并同步补齐 `primary_measure`、默认 `validation_clock: "latest"`）。
   - `mcp.ts` 将 `query` 注册为 `registerAppTool`（`CRYSTAL_CARD_URI`），为 `query`（当 `present !== false`）与 `rerun_card` 签发 `_meta.widget_token`；`crystal_widget.tsx` 对 `present: false` 优雅展示极简折叠提示，避免红字报错；`server/src/agent/runner.ts` 移除旧 `if (!cardShown && lastRunId)` 兜底补丁。

---

## 五、Milestone 3 · 第一性原理深度收口（五项单一真源统一）

> 对抗式 Review 暴露出的 12 处裂缝全部源于 5 个尚未完全收敛的真源接缝。拒绝逐条打补丁，通过以下 **5 项结构统一** 一次性从根上消除：

### 5.1 统一 `Metric × View` 执行等价性与来源血缘（零快路径分叉、零血缘丢失）
1. **主指标中文列名唯一真源（`packages/kernel/src/type_checker.ts`）**：
   - 在 `outputColumns(rel, vectorized, unit.primary_measure, unit.title)` 处统一落定：`role === "measure" && title === key && key === primary_measure && unit.title` 时取 `unit.title`；同步移除 `narrator.ts` 与 `view.ts` 中重复的兜底分支，保证快路径、包装路径、卡片与对比表 100% 一致。
2. **`composeView` 单指标快路径观察等价律（`packages/kernel/src/view.ts`）**：
   - 快路径在 `!dimension && view.group_by !== undefined` 时，不再盲目拒绝所有非空 `group_by`（也不再静默忽略 `group_by: []`），而是经静态 `typeCheck` 校验实际输出维度集合是否与 `view.group_by` 完全一致：一致则保持零包装放行，不一致则抛出 `PARAM_INVALID` 并报出实际固定分组维度。
3. **派生 Diff 与单指标身份唯一解析（`packages/kernel/src/view.ts` & `protocol.ts`、`server/src/kernel/query.ts` & `service.ts`）**：
   - 无论视图是否因 `filters` / `sort` / `limit` 触发包装，均从 `view_spec.metrics` 追溯唯一派生指标与官方父版本的 `DiffSummary` 传入 `executeCard`（同时补齐 `rerunCard` 路径），彻底保证 `payload.diff`、前端 `CrystalBoxCard` Diff 横幅与 `CrystallizeDialog` 父域预填全链路不丢；
   - `agentHandoff` 在 `payload.view_spec?.metrics.length === 1` 时透出真实的底层 `metric_id` / `version`（绝不把合成的 `view_xxxxxxxx` 交给 Agent）；`catalog({ inspect: { run_id } })` 同步暴露 `unit_id`、`unit_version` 与 `metrics`（来自 `view_spec.metrics`）；
   - `service.ts:crystallize(run_id)` 允许 Web 控制台对无筛选的单个人指标视图（`view_spec.metrics.length === 1 && !view_spec.filters?.length`）直接认证其底层个人指标定义，绝不把视图筛选条件污染进官方指标。
4. **`define_metric` 编译闭包完备性（`server/src/kernel/metric_definition.ts`）**：
   - 支持可选 `sample_params` 供声明了无 `default` 参数的指标通过静态 `typeCheck`；
   - 带 `based_on` 派生时先校验可见官方父指标，自动继承未显式传入的 `domain` 与 `params`（以及仍在输出度量列中的 `primary_measure`）；显式入参优先；
   - 未显式指定 `primary_measure` 且静态输出恰好只有 1 个度量列时，自动推断 `primary_measure` 为该唯一度量列并刷新输出列标题与 `caliber_preview`；
   - 对 Agent 返回的 `diff` 经 `compactDiff` 剥离原始 IR AST（`before` / `after` / `rewired`）。

### 5.2 统一 `SaveIntent` 唯一代数真源（`@pa/kernel/protocol` → Server / MCP / Web）
- 在 `packages/kernel/src/protocol.ts` 导出浏览器安全纯函数：
  - `SaveIntent = "live" | "snapshot" | "custom"`
  - `pinsForIntent(intent: "live" | "snapshot", trustBadge: TrustBadge, relative?: RelativeClockSpec)`：官方指标 `live` 使用 `logic_mode: "follow"`，草稿/派生指标 `live` 使用 `logic_mode: "pinned"`（均配 `vintage_mode: "latest"`、`clock_mode: "relative"`）；`snapshot` 统一三锁（`pinned` / `pinned` / `fixed`）。
  - `classifyPinIntent(pins, trustBadge): SaveIntent`：双向同构判定。
- `server/src/kernel/service.ts`（`saveViewByIntent`）、`server/src/kernel/discovery.ts`（`browse`）与 `web/src/features/studio/studio_model.ts`（`defaultPinForm` / `pinPreset` / `resolvedPinsBadge`）全部收束至这一处唯一真源。

### 5.3 统一全工具面 `ClockShorthand` 时钟语法
- `certify_metric` 的 `validation_clock` 与 `assertions[].clock` 复用与 `query` 一致的紧凑 `ClockShorthand` Schema（支持 `"latest"`、`"YYYY-MM"`、`"YYYY-MM-DD"`、`string[]` 与 `ClockSpec`，并在 `certify_metric` 拒绝 `last_N_*` 相对尾随简写），将 `certify_metric` 工具 Schema 从 5.4KB 压缩至 ~2KB，全工具面时钟语法 100% 统一。

### 5.4 统一一等代数对比契约 `QueryComparison`（Protocol → Server → Agent → `CrystalBoxCard`）
1. **浏览器安全协议（`packages/kernel/src/protocol.ts`）**：
   - 定义 `QueryComparisonDeltaSchema` 与 `QueryComparisonSchema`，在 `CrystalBoxPayload` / `CrystalBoxPayloadSchema` 中新增可选 `comparison?: QueryComparison`。
2. **自解释标签与诚实可比性（`server/src/kernel/query.ts` & `comparison.ts`）**：
   - `baselineView` 用父级官方指标标题重算 `view.title`；
   - `peer` 对比标签自动按实际变化轴生成（`org_scope` 组织/部门名、`filters` 列中文标题条件、`clock` 时点、`metrics` 指标名）；
   - `alignComparison` 始终输出 `reference_row_count`、在版本不同时输出 `reference_publication_version`、并在每条 delta 携带 `quantity`；
   - 诚实判定 `comparable`：当参照侧 0 行、或两侧均有行但分组键值 0 交集（如按默认 `organization_name` 分组却在两侧分别限定不同组织）时，`comparable = false` 并给出清晰自愈 `note`（引导核对 `lookup` 或设 `group_by: []` / 改按共有维度分组）。
3. **高信噪 Agent 投影（`server/src/kernel/agent_format.ts`）**：
   - `compactDiff` 剥离 `before / after / rewired` 原始 IR AST；
   - `compactComparisonForAgent` 在顶层 `columns` 已包含同 key 度量时省略每条 delta 上重复的 `measure_title` 与 `quantity`（仅跨指标配对保留 `reference_measure_key` / `reference_measure_title`）。
4. **双侧实时权限重验与卡片统一可视化（`server/src/kernel/store.ts` & `service.ts`、`packages/result-view/src/components/CrystalBoxCard.tsx`）**：
   - `runAlgebraicQuery` 产出 `comparison` 时，将其挂回主 run 载荷并通过 `store.attachComparison` 持久化至 `kernel_run`；
   - `getCrystalPayload` 遇到 `payload.comparison.reference_run_id` 时，经防环校验同步对参照 run 执行完整实时权限与治理重验（任一侧失效均 fail-closed 拦截）；
   - `CrystalBoxCard.tsx` 抽出统一 `<ComparisonTable />`，同时承接 `payload.comparison`（同比/环比/官方基线/版本漂移/对照切片全部在卡片内清晰呈现，含 `overall_delta`、`pp`/`%` 格式化、遮蔽计数与不可比提示）与按需点击的 `BaselinePanel`，零重复表格实现。

### 5.5 渐进式目录纯度、防错自愈、原子看板与收口卫生
- **`catalog({ inspect: { metrics } })`**：静态跑 1ms `typeCheck` + `narrateGraph` 直接输出人话 **`caliber`（业务口径卡）**；消除顶层与 `hybrid_unit` 元数据双重重复，仅在 `unfold: true` 时返回展开后的 `steps` 与 `output`（1:1 对齐 `define_metric` 入参）。
- **`lookup`**：当维度列 `source_ids.length === 0` 时返回 fail-closed 的 `note` 引导调用 `catalog({ inspect: { sources } })` 核对字段名或权限。
- **`query`**：支持 `limit: null` 显式清除继承的 `limit`；当 `from` 未命中视图/run 但恰好匹配当前查看者**可见的**指标 ID 时，报 `PARAM_INVALID` 提示改用 `metrics: [...]`（不可见对象仍 fail-closed 报 `NOT_FOUND`）。
- **`board`**：收敛冗余 `tile`/`tiles` 为唯一 `tiles` 数组；在落库任何自动保存视图之前先预校验全部瓦片的 `run_id` / `view_id` 与可见性，杜绝半途失败留下孤儿视图。
- **控制台与指南卫生**：`web/src/features/admin/audit_format.ts` 补齐 `query: "查询分析"` 与 `define_metric: "定义个人指标"`；`packages/kernel/src/instructions.ts` 在 `buildExploreGuide()` 示范 `param(group_by)` 默认值与中文度量 `title`，并清理 `buildWorkspaceInstructions` 中过时的 `analyze(mode="view")` 文案。

---

## 六、Milestone 4 · 艺术品级终极收口（四项全栈统一）

> 第二轮对抗式 Review（源码全检 + Demo 实测探针）暴露出 8 处破坏“所算即所见”、对比代数完备性或 SSOT 纯度的真实裂缝。全部通过以下 **4 项第一性原理收敛** 一次性清零，不打补丁：

### 6.1 视觉与内核排序单一真源 + MCP Widget 交互对称（`packages/result-view`、`web/src/widgets`）
1. **图表与表格忠实遵守 `view_spec.sort`**：
   - `packages/result-view/src/compiler/crystal_chart.ts`：当 `payload.view_spec?.sort?.length` 存在时，`compileCategorical` 与 `compileCrystalMatrix` 保留内核 `sort_limit` 产出的精确行序（不按 `ordered_values` 或主度量强行降序重排），确保升序、按次指标排序与 Top N 排行 100%「所算即所见」；无 `view_spec.sort` 时维持既有默认启发式排序。
   - `packages/result-view/src/components/CrystalBoxCard.tsx`：`TableStage` 在用户未手动点击列头排序（`sort === null`）且 `payload.view_spec?.sort?.length` 存在时，直接沿用内核行序；同时将表格底部 `overall_row` 展示条件与服务端 `computeOverallRow` 对齐为 `payload.rows.length >= (payload.view_spec?.limit !== undefined ? 1 : 2)`，让 `limit: 1` 的榜首卡片也能展示全司基准行。
2. **MCP Widget 卡片零 LLM 延迟切片闭环**：
   - `web/src/widgets/crystal_actions.ts` 与 `web/src/widgets/crystal_widget.tsx`：将 `CardEdit` 与 `rerunArguments` 扩展支持 `group_by` 与 `filters`，在 `HostedCrystalWidget` 中为 `CrystalBoxCard` 接通 `onRemoveFilter`（删除单条视图筛选胶囊直调 `rerun_card`）与 `onEditGroupBy`（从当前载荷维度与 `dimensions` 参数构造候选维度，支持一键切「整体」或切换维度）。

### 6.2 全栈唯一对比代数引擎（`server/src/kernel/comparison.ts` → `service.ts` / `boards.ts` / `card_actions.ts`）
1. **量纲分析公理守卫**：
   - `alignComparison` 校验配对度量列量纲兼容性（`quantitiesCompatible`）：相同 `quantity` 兼容；双侧均有明确 `quantity` 且不同（如 `stock` vs `rate`、`stock` vs `flow`）或单侧为严格量纲（`rate` / `duration` / `ordinal`）而另一侧无量纲时，禁止相减并判定 `comparable = false`，返回明确中文量纲冲突说明（如“两侧指标量纲不同（存量 vs 比率），不能直接相减对比”）。
2. **等长不相交多时点自动按期序对齐**：
   - 当两侧均带 `clock` 列（多时点趋势）且时点标签无交集时：若期数相等（如 `2026-01..2026-03` 对比 `2025-10..2025-12`，无论 `peer` 还是 `run_id` 对比），自动按期序位置 `(0..n-1)` 逐期对齐并标注双方 `clock_label` / `reference_clock_label`；若期数不等，判定 `comparable = false` 并诚实说明“两侧观察时点无交集且期数不同”；若单侧为多期、另一侧为单期，判定 `comparable = false` 并说明“两侧观察时点结构不同（单期 vs 多期）”。
3. **双侧空结果对称诚实判定**：
   - 无论双侧皆空、仅当前侧 0 行还是仅对照侧 0 行，均判定 `comparable = false`，`note` 以面向人的措辞说明原因；面向 AI 的自愈提示（引导 `lookup` 核对且禁止报为 0）由 `agent_format.ts` 的 `empty_result_note` / `empty_reference_note` 给出。仅在 `keys.length > 0` 且键值无交集时 `note` 才建议改为不分组或按共有维度分组，避免标量场景张冠李戴。
4. **全栈收敛到单一对比引擎**：
   - 在 `server/src/kernel/comparison.ts` 导出基于 `alignComparison` 的适配函数（如 `alignBaselineDeltas` / `payloadsComparable`），供 `service.ts:compareBaseline` 与 `boards.ts:compareTileDrift` 复用，彻底删除 `server/src/kernel/card_actions.ts` 中重复的 `rowIndex` / `baselineDeltas` / `payloadsComparable` 实现（`card_actions.ts` 收敛为纯 CSV 导出）。

### 6.3 个人指标修订闭包、目录平权与契约自愈卫生
1. **`define_metric` 修订自然继承 + 规范编译管线（`server/src/kernel/metric_definition.ts`）**：
   - 当传入的 `metric_id` 命中当前用户已有的 `personal` 单元（`prev`）时：
     - `based_on` 支持 `null` 显式解除派生；省略 `based_on` 时若 `prev` 为 `derived` 且父官方指标仍可读，自动延续其官方父血缘；
     - 未显式传入的 `domain`、`description`、`params` 与 `primary_measure` 按 `显式入参 > prev > parent` 自动继承；
   - 规范执行管线顺序：先静态编译与 `checkMetric`，完成 `primary_measure` 继承/推断并刷新输出列标题与 `caliber_preview`，最后在存在官方父指标时执行 `diffUnits` 与零差异拦截。
2. **`catalog` 平权、血缘与纯净载荷（`server/src/kernel/discovery.ts` & `tools.ts`）**：
   - `browse` 提取唯一 `metricIndexItem`：`metrics` 与 `personal_metrics` 平权输出 `supports_group_by` 及非维度参数名列表 `params`（仅当存在非维度参数时输出，如 `["hire_year"]`）；
   - `official_views` 始终诚实输出 `default_group_by`（当视图声明了 `group_by` 时不再隐藏）；
   - `inspect.metrics` 对 `derived` 指标输出 `lineage`（`parent_id`、`parent_version`、`patch_summary`）；
   - `inspect.run_id` 的 `diff` 经 `compactDiff` 剥离原始 IR AST，且在运行带 `comparison` 时输出经 `compactComparisonForAgent` 精简的 `comparison`；
   - `catalog` 参数严格校验：拒绝空的 `inspect: {}` 与 `inspect` 同传 `search`/`domain` 的矛盾调用；若未传 `inspect` 但同时传了 `search`/`domain` 与 `include_guide: true`，合并返回目录与指南（单传 `include_guide: true` 仍只返 `{ guide }`）。
3. **防静默吞参、报错文案与死代码清理（`server/src/kernel/service.ts`、`discovery.ts`、`index.ts`）**：
   - `service.ts` 清理过时的 `vintage_override` / `logic_override` 报错指引文案，统一指引 `pin_mode: "latest"`（并兼容提示看板升级）；
   - `saveViewByIntent` 拒绝 `intent: "snapshot"` 同传 `trailing_window` 以及 `action: "archive"` 携带保存字段的矛盾调用；
   - `lookup` 当维度列仅存在于可见 `entity_survival` 源时给出专属提示（全局存续流仅经 `attach_survival` 关联，不支持直接枚举）；
   - 删除零生产调用者的旧 `manageArtifacts` / `manageArtifactsInput` 化石接口（同步迁移仅余测试调用到 `saveArtifact` / `runArtifactCard` / `getArtifact` / `listArtifacts` / `archiveArtifact`）。

---

## 七、Milestone 5 · 纯代数上提 `@pa/kernel`、`QueryFrame` 解耦与 8 条可执行代数公理

> **第一性原理目标**：将所有零 I/O 的纯分析代数从 `server/src/kernel/` 收束到浏览器安全的 `@pa/kernel`（经 `@pa/kernel/protocol` 导出），把「纯查询坐标 `QueryFrame`」与「视图身份/发布元数据 `ViewSpec`」在类型上彻底分离，并用 **8 条可执行代数公理性质测试** 锁死全系统边界，彻底终结“浅拷贝漏字段 / 边角打地鼠”。

### 7.1 `packages/kernel/src/frame.ts`（零 I/O、零 `node:crypto`、浏览器安全）
1. **纯查询坐标 `QueryFrame`**：
   - `QueryFrameSchema = z.strictObject({ metrics, group_by?, filters?, clock?, sort?, limit? })`——严格仅含查询坐标，**绝不混入 `id / space / title / description / domain / presentation / assertions / invariants`**。
   - `frameOfView(view: ViewSpec): QueryFrame`：从 `ViewSpec` 剥离全部身份与发布元数据，提取纯查询坐标。
   - `frameToViewSpec(frame: QueryFrame, meta: { id, title, space?, description?, domain?, presentation? }): ViewSpec`：显式绑定元数据，`space` 默认 `"personal"`，编译期杜绝 `...base` 将旧官方视图的 `space: "official"` / `id` / `domain` / `description` / `presentation` 泄露到新查询。
2. **带字段依赖失效律的唯一变换 `transformFrame(base: QueryFrame | undefined, patch: QueryFramePatch): QueryFrame`**：
   - 支持 `metrics?`、`group_by?`、`filters?`、`clock?`、`sort?`、`limit?: number | null`、`param_edits?: Record<string, unknown>`（支持单指标直接改参以及 `^m_([0-9]+)_(.+)$` 多指标参数覆写，与 `group_by` 协同；歧义参数静态抛 `PARAM_INVALID`）。
   - **律 F1（替换 `metrics` 失效律）**：当 `patch.metrics` 传入且 `patch.sort === undefined` 时，仅保留 `base.sort` 中属于新 `group_by` 维度列的排序项，自动清除引用旧指标输出列的失效排序（不再需要调用点局部特判）。
   - **律 F2（变更 `group_by` 失效律）**：当 `patch.group_by` 传入且 `patch.sort === undefined` 时，自动裁剪 `base.sort` 中引用已被移出 `base.group_by` 的旧维度列（若全部裁剪则 `sort` 为 `undefined`）。
   - **律 F3（显式清零律）**：`patch.sort: []` 归一化为 `sort: undefined`；`patch.limit: null` 归一化为 `limit: undefined`；`patch.filters: []` 归一化为 `filters: undefined`（彻底清空继承筛选）。
   - **律 F4（视图身份边界）**：调用方基于 `from` 派生视图时，只有未替换 `metrics` 才沿用原视图的 `title` / `description` / `domain` / `presentation`；替换 `metrics` 一律新开 `personal` 视图并按新指标重算 `title`。
3. **全 5 轴坐标差异命名 `diffFrames(left, right, resolvers)`**：
   - 机械遍历查询坐标的全部 5 个正交轴：
     1. `org_scope`（`org_label`）
     2. `filters`（使用列中文标题规范格式化）
     3. `clock`（`clock_points` 范围标签）
     4. `group_by`（使用列中文标题格式化，维度集合或顺序不同即显式展示）
     5. `metrics`：
        - 指标身份（`unit_id` 序列不同 → 展示指标中文标题）；
        - 指标版本（同 `unit_id` 序列但显式版本不同 → 展示 `标题 vX`）；
        - 非维度标量参数（结合参数定义默认值解析两侧生效参数，任意非维度参数不同 → 格式化为 `参数中文标题=值`，例如 `入职年份=2024` vs `入职年份=2023`）。
   - 返回 `{ current_label, reference_label, changed_axes } | undefined`。

### 7.2 `packages/kernel/src/comparison.ts`（零 I/O、浏览器安全）
- 将 `quantitiesCompatible`、`alignComparison`（默认 `maxDeltas = 200`，零服务端常量依赖）与过渡适配 `alignBaselineDeltas` 从 `server/src/kernel/comparison.ts` 完整上提至 `packages/kernel/src/comparison.ts` 并从 `@pa/kernel/protocol` 与 `@pa/kernel` 导出。
- 删除 `server/src/kernel/comparison.ts`，服务端全部直接从 `@pa/kernel` 导入。

### 7.3 `packages/kernel/src/metric_revision.ts`（零 I/O、浏览器安全）
- 将个人指标定义与修订的纯代数管线 `compileMetricRevision(input, env)` 上提至 `@pa/kernel`：
  - 严格执行字段继承格律：`domain` 按 `input > prev > parent`；`description` 按 `input > prev`（绝不误抄官方父指标文案）；`params` 按 `input > prev > parent > []`；`primary_measure` 在静态 `typeCheck` 后按 `input > prev（若仍为输出度量） > parent（若仍为输出度量） > 唯一输出度量自动推断`，落定后刷新输出列标题与 `caliber`；
  - 若带 `parent`（且为 `certified`），执行 `diffUnits` 与零差异拦截，产出 `derived` 与完整 `lineage`。
- `server/src/kernel/metric_definition.ts` 瘦身为薄权限与入参外壳（Zod 校验 + `requireMetric` / `readable` / `based_on: null` 血缘解析 + `compactDiff`）。

### 7.4 `server/src/kernel/query.ts` 瘦身
- 全面改用 `@pa/kernel` 的 `frameOfView`、`transformFrame`、`frameToViewSpec`、`diffFrames`、`alignComparison`；
- 彻底删除 `edit()` 中的盲目 `...base`、删除 `compare_to` 第 346 行的局部 `sort: undefined` 补丁、删除手写 4 轴的 `peerLabels`。

### 7.5 8 条可执行代数公理测试套件（`packages/kernel/tests/algebraic_laws.test.ts` + 跨包覆盖）
1. **律 1 · 快慢路径观察等价律**：单指标（含可变维度与固定维度）走 `composeView` 快路径与包装路径，输出列、中文标题、错误码、`diff_from_certified`、`caliber` 100% 一致。
2. **律 2 · `QueryFrame` 变换闭包律**：笛卡尔积遍历基础帧（按度量排序、按维度排序、含 `limit`/`filters`）× 变换补丁（换 `metrics`、换 `group_by`、清 `sort: []`/`limit: null`/`filters: []`、`param_edits`），验证零悬空排序、零 `space: "official"` / 旧元数据泄露。
3. **律 3 · `diffFrames` 全 5 轴完备律**：分别及组合扰动 `org_scope`、`filters`、`clock`、`group_by`、`metrics(id / version / 显式 params / 默认值对比显式 params)`，断言恒产出非空且彼此不同的自解释标签与精确 `changed_axes`。
4. **律 4 · `alignComparison` 对比四公理**：遍历 3 种空结果对称态、完整 `7 × 7` 量纲兼容矩阵（6 种 `QuantityKind` + `undefined`）、`6 × 6` 时钟拓扑矩阵（无时钟 / 单期 / 同 3 期 / 不相交 3 期 / 不相交 2 期对 3 期 / 单期对多期）、以及单侧/双侧/整体行遮蔽单调性。
5. **律 5 · 指标修订继承格律**：完整真值表遍历 `(prev: 无 | draft | derived) × (based_on: 省略 | null | parent) × (显式/省略 domain/description/params/primary_measure)`，断言严格遵守 `input > prev > parent`、不误抄 `parent.description`、零差异拒绝。
6. **律 6 · `SaveIntent` 双射律**：遍历 `(live | snapshot) × (certified | derived | draft)`，断言 `classifyPinIntent(pinsForIntent(intent, badge), badge) === intent`。
7. **律 7 · 视觉排序保真律**（`packages/result-view/tests/`）：全方向/次指标/维度排序与 `limit: 1` 下图表、矩阵、表格 100% 保持内核行序。
8. **律 8 · 安全单调收缩律**（`server/tests/algebraic_surface.test.ts`）：收窄 `org_scope` 或撤销敏感域对目录、维度取值、查询与双侧对比恒满足单调非增与 fail-closed。

---

## 八、Milestone 6 · 三端绝对单轨（Triple Symmetry）与 `service.ts` 瘦身

> **第一性原理目标**：彻底消灭 `server/src/kernel/` 与前端中残存的上一代双轨化石，实现 **MCP === Web Agent === Web Studio === MCP Widget** 四处入口驱动唯一一套 `QueryFrame` 求值管线与唯一一套 `QueryComparison` 对比契约。

### 8.1 全栈唯一对比契约（消灭 `BaselineDeltaEntry` 与 `alignBaselineDeltas`）
- **统一协议（`packages/kernel/src/protocol.ts`、`console.ts`、`comparison.ts`）**：
  - `BaselineComparison` 改为 `{ derived_run_id, baseline_run_id, parent, baseline, comparison: QueryComparison }`；
  - `TileDriftComparison` 改为 `{ tile_id, artifact_id, drift, diff?, pinned, latest, comparison: QueryComparison }`；
  - 彻底删除 `BaselineDeltaEntry`、`BaselineDeltaEntrySchema` 与 `alignBaselineDeltas`——全仓只保留唯一对比行类型 `QueryComparisonDelta` 与唯一对比结果类型 `QueryComparison`。
- **统一服务端与前端消费（`server/src/kernel/{service.ts,boards.ts,tools.ts}`、`packages/result-view`、`web/`）**：
  - `service.compareBaseline` 与 `boards.compareTileDrift` 直接产出 `alignComparison(...)`（保留完整 `comparable`、`note`、`overall_delta`、`suppressed_delta_count`）；
  - `CrystalBoxCard.tsx` 的 `BaselinePanel` 直接透传 `baseline.comparison` 给 `<ComparisonTable />` 并展示诚实的 `comparison.note`（删除过时硬编码猜测文案与字段映射胶水）；
  - `DriftCompareSheet.tsx`、`board_model.ts`、`crystal_live.ts`、`crystal_actions.ts` 全面改用 `QueryComparison` / `QueryComparisonDelta`。

### 8.2 彻底消除旧执行双轨（`service.ts` 瘦身与三端单轨）
1. **`rerunCard` 全面收束到 `@pa/kernel` 的 `transformFrame`**：
   - 删除 `service.ts` 内重复的私有 `editView` 函数；`rerunCard` 直接用 `frameOfView` + `transformFrame(..., { group_by, filters, param_edits })` + `frameToViewSpec`，自动享受律 F2（切维自动清悬空排序）与完整血缘保留。
2. **Web Studio & Demo Seeder 切换至唯一查询入口 `runAlgebraicQuery`**：
   - `web/src/functions/studio.ts`：`runUnitFn` 与 `runViewFn` 直接走 `runtime.kernel.runAlgebraicQuery`（支持可选 `title` 覆写与 `dimensions` 参数自动映射至 `group_by`），彻底不再调用旧 `analyze`；
   - `server/src/cli/seed_demo.ts` 改走 `kernel.runAlgebraicQuery`。
3. **彻底删除历史双轨化石**：
   - 删除 `service.ts` 中已无任何生产调用者的 `analyze`、`analyzeView`、`analyzeInput`、`editView` 与重复的 `clockFrom`（用统一纯函数 `resolveFixedClock` 复用 `parseClockShorthand` 替代），同步清理 `server/src/kernel/index.ts` 导出；
   - 将仅余的旧测试调用（`server/tests/{demo_kernel,kernel_runtime,kernel_org_directory,kernel_boards,kernel_tools,services_and_api,agent_symmetry,algebraic_surface}.test.ts`）平滑迁移到 `runAlgebraicQuery` / `defineMetric`，完整保留 100% 测试语义与安全断言覆盖（数据库历史 `kernel_run` 行的向后兼容读取逻辑完整保留）。

---

## 九、验收门禁

1. `bun run check` 全绿零警告（Biome、Ruff、tsc、前端架构护栏、全部 Bun / Node 24 / Python 单测、Workspace 构建含 `crystal` widget、开源边界检查）。
2. `bun run validate-package demo --data-dir data/demo_semantic_data`（Bun 与 Node 24 双运行时一致通过）。
3. `bun run test:e2e`（Playwright 真实 Chromium + `/mcp` 协议 + Web Agent + 多版本漂移全绿）。
4. 新增与更新测试覆盖：
   - `catalog({})` 载荷体积门禁（Demo < 8KB）、`metrics` / `personal_metrics` 平权（`supports_group_by` & 非维度 `params`）、透明 `official_views.default_group_by`、`inspect(metrics)` 业务口径卡 `caliber` 与派生 `lineage`、`inspect(unfold: true)` 展开 `steps`/`output`、`inspect(run_id)` 透出 `unit_id`/`metrics`/`compactDiff`/`comparison`、空 `inspect: {}` 与矛盾参拦截、`include_guide: true`、术语检索；
   - `lookup` 组织树与维度值 RLS / k-匿名 / 强匿名边界、无效列及 `entity_survival` 专有列 fail-closed 提示；
   - `define_metric` 草稿与 `based_on` 自动继承 `params`/`domain`/`primary_measure`、同用户修订自动继承 `prev` 参数与派生血缘（`based_on: null` 可解除）、单度量自动推断、中文主度量标题、`sample_params`、零 Diff 拒绝、无 AST 泄露、跨用户无碰撞无存在性泄露；
   - `query` 全部切片组合（含单指标快路径固定分组等价、`sort` / `limit` / `limit: null` 清除、跨 🟢/🔵/🟣 混排、派生视图保留 `payload.diff`、`from=<visible_metric_id>` 自愈报错、`overall_row` 及 `limit + k > 1` 互补披露守卫、全部 6 种 `compare_to` 量纲分析守卫 / 等长不相交多期自动期序对齐 / 双侧空结果对称判定 / 自解释标签 / 卡片挂载与双侧实时权限重验、`present: false`）；
   - `save_view` 与 Web Studio 共用唯一 `SaveIntent`（草稿/派生 `live` 一致性）、拒绝 `snapshot + trailing_window` 等矛盾入参，及 `board` 单 `tiles` 原子校验、自动排版与定稿封存；
   - `certify_metric` 紧凑 `ClockShorthand` Schema、仅对 `admin` 动态注册（P1 对称校验）及 Studio 单个人指标视图认证闭合；
   - `CrystalBoxCard` & `compileCrystalChart` 忠实遵守 `view_spec.sort`（升序、按次指标排序）、`limit: 1` 显示 `overall_row`、统一 `<ComparisonTable />` 单测与真实浏览器渲染校验；
   - `HostedCrystalWidget` 支持 `onRemoveFilter` 与 `onEditGroupBy` 零 LLM 延迟重算；
   - Web 控制台与看板漂移对比（经统一 `alignComparison` 引擎）零回退。
