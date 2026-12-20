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

## 五、验收门禁

1. `bun run check` 全绿零警告（Biome、Ruff、tsc、前端架构护栏、全部 Bun / Node 24 / Python 单测、Workspace 构建含 `crystal` widget、开源边界检查）。
2. `bun run validate-package demo --data-dir data/demo_semantic_data`（Bun 与 Node 24 双运行时一致通过）。
3. `bun run test:e2e`（Playwright 真实 Chromium + `/mcp` 协议 + Web Agent + 多版本漂移全绿）。
4. 新增与更新测试覆盖：
   - `catalog({})` 载荷体积门禁（Demo < 8KB）、`inspect(unfold: true)`、`include_guide: true`、术语检索；
   - `lookup` 组织树与维度值 RLS / k-匿名 / 强匿名边界；
   - `define_metric` 草稿与 `based_on` 派生、零 Diff 拒绝、跨用户无碰撞无存在性泄露、同用户修订递增；
   - `query` 全部切片组合（含 `sort` / `limit` Top N、跨 🟢/🔵/🟣 混排、`overall_row` 及 `limit + k > 1` 互补披露守卫、全部 6 种 `compare_to` 对齐与遮蔽、`present: false`）；
   - `save_view` 双自然意图与 `board` 自动排版/定稿封存；
   - `certify_metric` 仅对 `admin` 动态注册（P1 对称校验：`/mcp` 与 Web Agent 对同一角色看到完全一致的工具集），支持 `primary_measure`；
   - Web 控制台既有功能零回退。
