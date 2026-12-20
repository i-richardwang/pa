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
   - `rerun_card` / `compare_baseline` / `export_csv` 保留为 `app-only`（须持 `_meta.widget_token`）服务卡片零 LLM 延迟交互；逐人实名 `inspect_records` 严格空气隔离在 Web 控制台 App RPC，永不注册到 `/mcp` 或模型上下文。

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
| App | `rerun_card` / `compare_baseline` / `export_csv` | `app`（需 `widget_token`） | MCP Widget 零 LLM 延迟确定性直算 |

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

## 六、验收门禁

1. `bun run check` 全绿零警告（Biome、Ruff、tsc、前端架构护栏、全部 Bun / Node 24 / Python 单测、Workspace 构建含 `crystal` widget、开源边界检查）。
2. `bun run validate-package demo --data-dir data/demo_semantic_data`（Bun 与 Node 24 双运行时一致通过）。
3. `bun run test:e2e`（Playwright 真实 Chromium + `/mcp` 协议 + Web Agent + 多版本漂移全绿）。
4. 新增与更新测试覆盖：
   - `catalog({})` 载荷体积门禁（Demo < 8KB）、`inspect(metrics)` 业务口径卡 `caliber` 与去重、`inspect(unfold: true)` 展开 `steps`/`output`、`inspect(run_id)` 透出 `unit_id`/`metrics`、`include_guide: true`、术语检索；
   - `lookup` 组织树与维度值 RLS / k-匿名 / 强匿名边界及无效列 fail-closed 提示；
   - `define_metric` 草稿与 `based_on` 自动继承 `params`/`domain`/`primary_measure`、单度量自动推断、中文主度量标题、`sample_params`、零 Diff 拒绝、无 AST 泄露、跨用户无碰撞无存在性泄露、同用户修订递增；
   - `query` 全部切片组合（含单指标快路径固定分组等价、`sort` / `limit` / `limit: null` 清除、跨 🟢/🔵/🟣 混排、派生视图保留 `payload.diff`、`from=<visible_metric_id>` 自愈报错、`overall_row` 及 `limit + k > 1` 互补披露守卫、全部 6 种 `compare_to` 自解释标签 / 诚实 `comparable` / `reference_row_count` / `reference_publication_version` / 卡片挂载与双侧实时权限重验、`present: false`）；
   - `save_view` 与 Web Studio 共用唯一 `SaveIntent`（草稿/派生 `live` 一致性）及 `board` 单 `tiles` 原子校验、自动排版与定稿封存；
   - `certify_metric` 紧凑 `ClockShorthand` Schema、仅对 `admin` 动态注册（P1 对称校验）及 Studio 单个人指标视图认证闭合；
   - `CrystalBoxCard` 统一 `<ComparisonTable />` 单测与真实浏览器渲染校验；
   - Web 控制台既有功能零回退。
