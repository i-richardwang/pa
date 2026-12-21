# PA · 全栈第一性原理重塑架构规格（Artwork Overhaul）

> **定位**：继 `@pa/kernel` v3.6 静态治理内核、`Metric × View × Board` 三层本体与 5+1 代数 MCP 工具面（PR #25–#29）之后，对全仓剩余所有模块执行彻底、零历史包袱的第一性原理重塑——消除 PA v2 遗骸、修复全部隐藏正确性与交互缺陷、实现人机三端代数平权，并把视觉呈现、控制台交互、服务端底座、内置 Agent 与仓库文档全部提升到“艺术品级”统一标准。

---

## 一、六条全局不可妥协公理

1. **单一真源（SSOT）与零历史包袱**：删除一切死表、死迁移逻辑、死代码、死依赖、死文档与双轨实现；所有格式化、权限规则、保存意图、对比代数与声明式目录元数据全栈唯一真源。
2. **语义内核纯粹性与协议轻量化**：`@pa/kernel` 专注纯粹语义计算与治理；`@pa/kernel/protocol` 保持纯浏览器安全、零循环依赖，运行时绝不拖拽 SQL 解析器、类型检查器、1,200 行叙述器或 LLM 提示词进浏览器/Widget。
3. **产品核心与语义包彻底解耦**：公开产品核心（内核、服务端、前端、CLI）绝不写死任何 Demo 或企业列名、敏感域名、指标 ID 或示例提示词；一切组织层级、维度隐藏/排序、敏感域标题均来自声明式语义包（且对既有外部私有包保持向后兼容的可选默认值）。
4. **人机三端代数平权**：`query` 的全部正交能力（`compare_to`、服务端 `sort` / Top N `limit`、`neq` 及范围筛选、多指标动态增删、个人指标 `personal_metrics`）在 MCP、内置 Agent、Web 控制台与 MCP Widget 保持最大程度对称，不再出现“人点不到、只能求 AI”的倒挂。
5. **诚实治理与持久可信**：治理与权限边界绝不撒谎（消除 admin 敏感域假开关、区分缓存过期与权限吊销、区分隐私遮蔽与数据缺失、区分右删失与完整周期）；实名明细持续严格空气隔离在 Web App RPC。
6. **克制、高信噪、所算即所见的视觉工艺**：用语义图形语法取代硬编码 `if/else` 与 v2 遗骸；用清晰图底层次、WCAG ≥ 3:1 语义色板与统一中文产品术语取代平铺白框与多套控件混搭。

---

## 二、因果分层四阶段路线（Bottom-Up → Top-Down，零返工）

```text
Stage 1 (@pa/kernel 纯化 · 语义修正 · 声明式目录 · Manifest v3)
   ↓  锁定纯协议边界、筛选/时间/叙述语义、声明式层级与敏感域元数据
Stage 2 (Server 拆解 · 存储净化 · 权限清正 · 统一 RPC · Agent 运行时重生)
   ↓  锁定服务边界、消除 24h 对话炸弹、统一 Web/MCP 查询/对比/个人指标/看板能力
Stage 3 (packages/result-view 语义图形语法 · 模块化 CrystalBoxCard · 全能 MCP Widget)
   ↓  清退 v2 尸体、修 0px 看板图与负数方向、落地图形化对比/热力矩阵/WCAG 色板
Stage 4 (Web 控制台 Studio / Boards / Units / Admin / Shell 美学重塑 · 文档与插件真相归位)
   ↓  三端代数平权、真 12 列交互网格、血缘图与预跑口径卡、清理全部死原语与 v2 文档
```

---

## 三、Stage 1 · `@pa/kernel` 外围纯化、语义修正与声明式发布契约

### 1.1 `@pa/kernel/protocol` 边界收束与零循环依赖
- **拆分共享原语**：抽出零依赖纯类型/轻 Schema 叶模块（如 `packages/kernel/src/schema_primitives.ts`），统一收口全仓重复定义的 `TrustBadge` / `TrustBadgeSchema`、`ScalarSchema`、`QuantityKindSchema`、`TimeUnitSchema`、`ISO_DATE_RE` / `ISO_MONTH_RE`、`isRecord`、`canonical`。
- **瘦身 `@pa/kernel/protocol` 运行时图**：
  - `packages/kernel/src/protocol.ts` **禁止**在运行时 `export *` 或导入 `type_checker.ts`、`lifecycle.ts`、`narrator.ts`、`expr_parser.ts`、`hybrid.ts`、`instructions.ts`、`metric_revision.ts`、`view.ts`、`compiler.ts`、`executor.ts`、`digest.ts`。
  - 纯类型继续通过 `export type *` 导出（零运行时字节）；浏览器/Widget 实际需要的纯函数（`pinsForIntent`、`classifyPinIntent`、`isArtifactFullyLocked`、`agentHandoff`、`agentHandoffPrompt`、`parseClockShorthand`、`shiftComparisonClock`、`frameOfView`、`transformFrame`、`frameToViewSpec`、`diffFrames`、`alignComparison`、`quantitiesCompatible`、`formatAuthError`）来自纯叶模块。
  - `HybridUnitSchema` 改为纯结构 Zod Schema（校验步骤数组与顶层字段形状），**严禁**在 `protocol.ts` 内调用 `compileHybridUnit` 拉入完整 SQL 解析器。
  - 消除 `packages/kernel/src/` 内全部循环导入（`protocol <-> console`、`protocol <-> comparison`、`type_checker <-> check_*`：将共享检查上下文类型抽到 `check_context.ts`）。
  - 统一三套图钉模式类型命名，消除 `ResolvedPins.logic.mode` 在 `"follow"` 与 `"latest"` 之间的翻译补丁。

### 1.2 彻底清理内核死化石
- **删除 8 补丁 `fork` 死语言**：移除 `lifecycle.ts` 中 `GraphPatch` / `insertAfter` / `patchNode` / `patchSummary` / `applyPatch` / `fork`；移除 `hybrid.ts` 中 `HybridPatch` / `PATCH_KEYS` / `compilePatch` / `compileHybridPatches`；移除 `instructions.ts` 中 `PATCH_GUIDE` 与 `buildWorkspaceInstructions`（仅保留现役 `buildExploreGuide()`）；清理 `service.ts` / `store.ts` / `tools.ts` 中仅用于旧 `fork` 的死分支（历史数据库行读取保持兼容）。
- **删除 `transform_plugin` 9 文件死桩**：从 `ir.ts`、`hybrid.ts`、`check_rows.ts`、`type_checker.ts`、`compiler.ts`、`executor.ts`、`narrator.ts`、`drilldown.ts` 及相关测试中彻底清除无任何生产实现的 `transform_plugin` 节点与临时表插桩代码。
- 保留 `process_event` 角色以兼容即将接入的招聘/晋升流程数据。

### 1.3 修复内核三大真实语义缺陷
1. **`view.ts:injectFilters` 队列归属语义修正 + 扩展筛选代数**：
   - 在实体层 `left_join` / `semi_join` / `anti_join` / `attach_survival` 中，`injectFilters` 仅向**归属主队列一侧**推入视图筛选（`org_attribution.mode === "right"` 推右侧，其余推左侧），绝不把队列属性筛选错推入右侧结局/历史快照表（根治 `hire_cohort_retention` 筛选职级时把晋升员工错判离职的 bug）。
   - `view_filter.ts` 扩展支持 `eq`、`neq`、`in`、`not_in`、`gt`、`gte`、`lt`、`lte`、`is_null`、`is_not_null`；强匿名调研源依然严格 fail-closed 仅允许安全切片维度的 `eq` / `in`。
   - 支持对聚合输出中存在但原始 scan 未直接携带的派生/重命名维度列做安全后置筛选（Cohort 层 `filter` 位于 k-匿名门控之后）。
   - 占比指标含无分组全局分母（`totals`）时，保持 `groups.includes(f.column)` 走后置切分避免变 100%，并在口径卡中清晰区分“人群前置筛选”与“结果后置切片”。
2. **`date_diff` 语义唯一真源**：
   - 统一 `executor.ts:evalRowExpr` 与 `compiler.ts`（DuckDB `date_sub`）的 `date_diff` 定义，均按完整经过单位（complete elapsed `day` / `month` / `year`）计算，消除 `2025-12-31` 到 `2026-01-01` 编译器得 0、不变量求值器得 1 的矛盾，并补单测覆盖边界日期。
3. **统一时间粒度代数**：
   - 补齐 `SourceSpec.time_grain` 支持 `"day" | "week" | "month" | "quarter" | "year" | "wave"`；`date_trunc` 支持 `"day" | "week" | "month" | "quarter" | "year"`；
   - 修复 `compiler.ts:truncate("wave", ...)` 与 `at(clock)` 在 `YYYY-MM` 月末解析 vs `YYYY-MM-01` 波次月首存储时的 0 行失配问题（按月对齐或匹配波次所在月）；
   - 修复 `temporal.ts:shiftComparisonClock` 支持 `YYYY-Q[1-4]` 季度标签与 `YYYY` 年份标签的 `yoy` / `mom` 精确偏移（`quarter` 的 `mom` 报错或按上季语义清晰界定，`yoy` 减 1 年；`year` 的 `yoy` 减 1 年）。

### 1.4 声明式目录与治理元数据（消灭前后端全部硬编码列名/敏感域名）
- **`Catalog` / `OrgScopeSpec` / `ColumnSpec`（全部可选、100% 向后兼容外部语义包）**：
  - `OrgScopeSpec` 新增可选 `dept_label_column?: string`（替代 `org_directory.ts` 硬编码 `"department_name"`）与 `hierarchy?: string[]`（声明有序下钻层级，如 `["organization_name", "department_name"]`，替代 `dimension_catalog.ts` 硬编码 `ORG_HIERARCHY`）。
  - `ColumnSpec` 新增可选 `hidden?: boolean`（隐藏技术列如编码/路径，不出现在业务维度选择器）、`groupable?: boolean`、`display_order?: number`。
  - `WorkspaceSource` / `WorkspaceColumn`（`console.ts`）透传 `org_hierarchy?: string[]`、`hidden?: boolean`、`groupable?: boolean`、`display_order?: number`。
- **`GovernancePolicy` 新增可选 `sensitivity_domains?: Record<string, { title: string; description?: string }>`**：
  - 敏感域的中文名与说明声明在 `policy.yml`，随 `LiveGovernanceInfo` 透传到管理台与个人资料页，彻底消灭前端硬编码 `restricted_metrics` / `restricted_perf`。
- **消除内核硬编码实体/列名**：
  - `catalog.ts:isPersonIdentity` 基于 `identity.person_entity`（或显式策略）而非硬编码 `entity === "employee"`；
  - `instructions.ts`、`ir.ts`、`hybrid.ts` 清除默认 `"organization_name"` 硬编码泄露。
- 同步更新 `demo/catalog.yml` 与 `demo/policy.yml` 示范全部声明式字段，并修复 `demo/units/hire_cohort_retention.yml:77` 在部门子树授权下的 `ORG_ATTRIBUTION_AMBIGUOUS` 缺陷（改为 `at12_department_id = department_id` 并在 `demo/fixtures/` 补部门子树权限回归夹具）。

### 1.5 `narrator.ts` 口径编译器净化与执行安全守卫
- **修复 `narrator.ts` 正确性**：
  - 修复带中文标题的中间度量在 `caliberMetrics` 中公式被吞掉（`narrator.ts:927`），确保草稿与复合指标完整展示分子分母公式；
  - 补全 `window` 分区/排序叙述、`attach_survival` 右侧列追溯、`spineContext` 多源合并窗口；
  - 消除硬编码 `"按员工去重"` / `"核验全司在职去向"`（从源标题与实体名推导）；
  - 合并重复的 `renderTime` / `renderReaderTime` 与 `renderBinding` / `renderReaderBinding` 切换分支。
- **执行层防爆护栏（`executor.ts`）**：
  - `ExecuteInput` 支持可选 `signal?: AbortSignal`（触发 `conn.interrupt()`）与 `max_rows?: number`（超过上限前拦截，防止百万行撑爆 JS 堆）；
  - 当目录已针对不可变发布完成物理类型实证（`catalog.verified_vintage === manifest.vintage`）时，跳过每次查询重复执行的 `DESCRIBE` + `parquet_schema` 全表探测，仅在未实证目录上执行（保留安全零妥协，单次查询 DuckDB 元数据开销归零）。

### 1.6 Manifest v3 统一与架构护栏升级
- `PublicationManifestSchema` 扩展可选 `files?: Record<string, { sha256?: string; rows?: number; available_through?: string }>`，支持原生 v3 清单执行完整 SHA-256 校验；`demo/generate_demo_data.py` 升级输出原生 v3 manifest（`schema_version: 3` + `vintage` + `published_at` + `watermarks` + `files`），同时 `catalog_loader.ts:normalizeManifest` 保留薄 v2 兼容适配器服务外部私有包。
- `scripts/check_frontend_architecture.ts` 升级：
  - 扫描 `packages/kernel/src/`，强制验证 `@pa/kernel/protocol` 的运行时传递依赖不含 `compiler`/`executor`/`type_checker`/`narrator`/`expr_parser`/`hybrid`/`instructions` 及 Node 内置模块，且 `packages/kernel/src/` 零循环依赖。
- `scripts/check_open_source_boundary.py` 升级：递归检查任意路径下的 `.mcp.json`（含 `plugins/pa/.mcp.json`），补强常见 API Key / JWT / 截图边界检查。

---

## 四、Stage 2 · 服务端底座拆解、存储净化、权限清正与 Agent 运行时重生

### 2.1 存储净化、索引补齐与 GC（Migration `0013_purify_storage_and_agent_cards.sql`）
- **清退 PA v2 幽灵**：在 `0013` 中 `DROP TABLE IF EXISTS` 清理全部 8 张零引用死表（`query_run`、`report`、`report_revision`、`board`、`export_ticket`、`usage_log`、`record_projection_audit`、`export_audit`）以及彻底孤立的死表 `feedback`（同步删除 `feedback_service.ts`、`FeedbackPanel.tsx` 及相关死 RPC/测试，消除僵尸功能）。
- **补齐全部缺失索引与并发锁列**：
  - `CREATE INDEX IF NOT EXISTS kernel_audit_log_created ON kernel_audit_log(created_at DESC);`
  - `CREATE INDEX IF NOT EXISTS kernel_audit_log_user ON kernel_audit_log(user_id, created_at DESC);`
  - `CREATE INDEX IF NOT EXISTS kernel_audit_log_action ON kernel_audit_log(action, created_at DESC);`
  - `CREATE INDEX IF NOT EXISTS kernel_board_visibility ON kernel_board(visibility, archived_at, updated_at DESC);`
  - `CREATE INDEX IF NOT EXISTS kernel_board_tile_artifact ON kernel_board_tile(artifact_id);`
  - `ALTER TABLE kernel_board ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;`（替代脆弱的毫秒时间戳并发判断）。
- **新增 `kernel_agent_card` 持久化表**：
  - 随 `kernel_agent_turn` 级联删除（`ON DELETE CASCADE`），持久化对话中展示/引用卡片的不可变聚合载荷与元信息（不含任何逐人 PII、不受 24h 临时缓存过期影响）。
- **清理死列与实现 `kernel_run` 清理**：
  - 停止写入死列 `assertions_json` 与 `context_turn_id`；`KernelStore` 新增 `purgeExpiredRuns()` 并在写入/周期任务中低频回收过期临时运行。
  - 修复 `sqlite.ts:transaction()` 支持基于 `SAVEPOINT` 的可重入嵌套事务，且保留原始异常不被失败回滚掩盖。

### 2.2 拆解 2,324 行 `KernelService` 上帝类 + 消除每请求全盘哈希风暴
将 `server/src/kernel/service.ts` 拆解为职责单一、边界清晰的协作者（保留对外门面方法兼容现有调用）：
1. **`PublicationManager`**（`server/src/kernel/publication_manager.ts`）：
   - 按 `realpath(current)` + 目录/文件 `mtimeMs`/`size` 做快速指纹缓存（仅路径或文件元数据变化时才重读磁盘与计算 SHA-256），消除每次 HTTP 请求全盘 SHA-256 哈希 40 个文件；
   - 启动与切换发布时统一执行 **SHA-256 摘要 + 水位完整性 + 封闭枚举实证**（与 `validate-package` 逻辑单一真源，彻底消除加载器与校验器裂脑）。
2. **`UnitRepository`**（`server/src/kernel/unit_repository.ts`）：
   - 缓存已校验的 `UnitRegistry`，仅在 `define_metric` / `certify_metric` 写库时精确失效，消除每次请求全表重读重解析 `kernel_unit`。
3. **`QueryExecutionService`**（`server/src/kernel/query_service.ts`）：
   - 唯一求值管道：承接 `runAlgebraicQuery`、`rerunCard`、`compareBaseline`、`exportCsv`、`listDimensionValues`；
   - **`rerunCard` 代数平权升级**：全面支持 `clock`、`params`、`group_by`、`filters`、`sort`、`limit`、`compare_to`、`org_override`、`metrics`，让 Web Studio 与 MCP Widget 享有与 MCP `query` 100% 一致的切片/排序/TopN/对比能力！
   - **修复 `listDimensionValues` 多源截断 bug**：对所有可见且含目标列的 `source_ids` 取并集（强匿名源仍严守 `safe_slice_dimensions` 与 k-匿名阈值）。
   - **修复 `describeKernelError` 权限错误分类 bug**：401/403 `PlatformError` 严格映射为 `disposition: "stop_and_explain"`。
4. **`ViewService`**（`server/src/kernel/view_service.ts`）：
   - 统一拥有已存视图（`kernel_artifact` 表）的保存、查询、漂移检查、版本升级与归档——**彻底切断 `KernelBoardService` 直连 `kernel.store` 的穿透耦合**；
   - 消除 `boards.ts:compareTileDrift` 与 `query.ts:compare_to("latest")` 的重复代码；
   - `KernelBoardService` 新增 **`cloneFreeze(principal, boardId, { title })`**（非破坏性另存为定稿汇报副本）、**`batchUpgradeDrift(principal, boardId)`**（一键升级看板全部漂移瓦片）、基于 `revision` 的乐观锁、以及事务化的 `board_actions`（消除孤儿视图）。
5. **`DrilldownService`**（`server/src/kernel/drilldown.ts`）：
   - **修复共享视图下钻真 bug**：传递 `resolverForArtifact` 使他人共享的含个人/派生指标视图可正常下钻；
   - 用单条窗口查询（`count(*) OVER()` + `count(DISTINCT guard.key) OVER()`）将 3 次全量扫描压缩为 1 次；
   - 新增服务端**关键词搜索（`search`）与安全列排序（`sort_by` / `sort_dir`）**，依然 100% 空气隔离在 Web App RPC。
6. **`AuditService`**（`server/src/kernel/audit_service.ts`）：
   - 批量关联 `auth.db` 用户姓名与邮箱（彻底消灭管理台原始 UUID）；
   - 补齐 5+1 工具完整审计动作分类与 PII 下钻专项筛选。

### 2.3 清正权限与认证模型
- **拆清“操作能力”与“数据敏感域”**：
  - `user_authorization` 仍复用稳定表结构或新增 `allow_drilldown` 清晰映射，对外 DTO 明确拆出 `allow_drilldown: boolean` 与 `sensitive_scopes: string[]`（仅包含 `policy.yml` 中真实声明的敏感域，彻底清除伪敏感域 `restricted_detail` 混入与死去的 `restricted_metrics`！）。
  - **终结 Admin 治理谎言**：管理员隐式拥有全敏感域与实名权限，服务端拒绝/忽略对其单独编辑敏感域并在 DTO 返回 `implicit_all_sensitivities: true`，前端诚实展示为“管理员默认拥有全部敏感域”锁定态。
- **组织授权与部门划转严谨化**：
  - 保存用户授权时对照 `KernelOrgDirectory` 严格校验 `organizations` 与 `department_ids` 存在性；
  - `KernelOrgDirectory` 在构建部门路径索引时区分**最新有效路径**（按源最新时间切片的规范路径），避免部门跨组织划转后授予单个 `department_id` 静默获得旧组织子树权限；
  - 读取 `org_scope.dept_label_column` 而非硬编码 `"department_name"`。
- **认证与 MCP 壳加固**：
  - `user_service.ts` 重置密码与封禁时同步吊销该用户的 `oauthRefreshToken`、`oauthAccessToken` 与 `apikey`；
  - `users.list` 批量读取 `user_authorization` 消除 N+1；
  - `core/auth.ts` 对 `/api/auth/oauth2/register` 施加 IP 限流与客户端数量上限防 DoS；
  - `mcp.ts` 复用工具膜单例、使用真实服务名与版本、签发**带 TTL（24h）与作用域绑定、基于持久密钥派生**的 `widget_token`；
  - CLI `account_store.ts` 轻量加载目录/策略元数据而非拉起整套 DuckDB + 全表扫描；`seed_demo.ts` 改为读取 `demo/` 声明而不再硬编码 Demo 指标 ID。

### 2.4 统一 Web RPC 边界（`web/src/functions/*`）
- 替换浪费全库重算的 `getWorkspaceFn` 为轻量的 `listSourcesFn`（直接返回当前可见数据源、字段元信息与水位）；
- 统一 Studio 查询 RPC 到单一 `runQueryFn`（对齐 `queryInput` 支持 `from` / `metrics` / `group_by` / `filters` / `clock` / `sort` / `limit` / `compare_to` / `org_override`），并新增 `listPersonalMetricsFn`、`inspectMetricFn`（预跑返回 `CaliberCard` 与依赖血缘）、`certifyMetricFn`、`cloneFreezeBoardFn`、`batchUpgradeBoardFn`；
- 全部 Server Function 强制走显式 Zod 校验（修复 `updateBoardFn` 传非法对象抛 500 的漏洞），统一错误映射保留 `KernelRequestError.code` 与 `disposition`。

### 2.5 内置 Web Agent 运行时重生（`server/src/agent/*`）
1. **根治 24h TTL 级联抹除炸弹**：
   - 将对话卡片持久化到 `kernel_agent_card`（无 24h 过期）；
   - `validatedTurns` 单次构建 `PublicationSnapshot` + `ViewerContext`（消灭 O(T+R) 全盘哈希与反序列化风暴），对每轮执行**实时权限与活治理重验**：权限仍覆盖则正常展示与进入上下文，权限真正收紧才诚实隐藏；若底层发布版本已更新，卡片附带轻量“数据版本已更新，可一键刷新”提示，绝不伪造“权限已变更”。
2. **服务端权威 `handoff`**：
   - 前端只传 `{ run_id, org_override? }`，服务端自行鉴权读取 run 并构造可信上下文注入 LLM，彻底堵死客户端伪造 Prompt 注入与错误写入 `user` turn 卡片的问题。
3. **上下文工程与稳定性**：
   - 按字符/估算 Token 预算对历史轮次执行滑窗裁剪（保留首轮目标上下文 + 最近完整轮次 + 精简摘要），同时记录每轮关键工具产出摘要（如已定义的 `metric_id`、`run_id`）让多轮对话连贯；
   - 多步助手文本之间自动插入段落分隔符；
   - 会话级内存写锁防止同 `session_id` 并发请求踩踏；
   - 将 `AbortSignal` 贯通至 `tool.execute` → DuckDB `conn.interrupt()`；
   - 保护 SSE 响应头 `Cache-Control: no-cache, no-transform` 不被 `applySecurityHeaders` 或 `web/src/server.ts` 覆盖；
   - `provider.ts` 正确识别 `finish_reason === "length"`（显式提示截断而非静默吞掉）、支持 `usage` 与瞬态 429/5xx 指数退避重试。

---

## 五、Stage 3 · `packages/result-view` 语义图形语法引擎、模块化 `CrystalBoxCard` 与全能 MCP Widget

### 3.1 彻底清理 PA v2 尸体与修零容忍缺陷
- 删除 `packages/result-view/src/view.css`、`scene.ts` 中 7 个死特征、死 Pie/Donut 引擎、死值标签胶囊引擎、死横向多系列柱图分支、死 `share`/`comparison` 读数分支与零外部调用导出。
- **修复看板 0px 图表消失**：废除脆弱的 `fill: true` 无高度绝对定位模型，所有图表在 `card` 与 `tile` 场景下均具备确定性响应式高度（`tile` 使用紧凑高度 `220–260px`、`card` 使用 `300–340px`，支持外部全屏自适应撑满）。
- **修复 `RankRows` 负数方向伪造**：当序列包含负值时自动切换为**以 0 轴为中心的双向发散条形图**（正向向右采用主/正色，负向向左采用语义负色），并保留清晰的 0 参考线。
- **建立全栈唯一数值与差值格式化 SSOT（`packages/result-view/src/compiler/format.ts`）**：
  - `formatMeasureValue(value, col)`：按 `QuantityKind` 与数值本身精确格式化——`rate` 百分比 1 位小数、`stock`/`flow` 若为整数不带小数、若为小数（如 `active_fte`、`ytd_avg_headcount`）保留至多 2 位小数，绝不 `Math.round()` 篡改数据！统一 `zh-CN` 与 Unicode `−`。
  - `formatMeasureDelta(delta)`：比率统一 `pp`、普通量纲带正负号与百分比变化，图表、排行条、KPI、表格、对比表与看板 `DriftCompareSheet` 100% 共用。
- **修复降序排序空值/遮蔽置顶**：`TableStage` 排序 comparator 无论升序降序始终强制 `null` 与 `suppressed` 沉底（`NULLS LAST`）。
- **性能优化**：`EChart.tsx` 悬停读数卡定位改用 DOM ref + `requestAnimationFrame`（零 React 60Hz 重渲染）；图例悬停改为局部 `setOption(focusPatch)` 而非 `notMerge: true` 整张 SVG 销毁重建。

### 3.2 语义图形语法编译器（`QuantityKind × TimeShape × Comparison × Governance`）
1. **严格遵守 `ViewSpec.presentation` 与 `primary_measure`**：
   - 尊重 `default_view: "auto" | "chart" | "table" | "kpi"`；
   - 多指标时始终以 `primary_measure` 为默认首选，永不静默截断 #5+ 指标（超出视觉承载槽位时提供清爽的指标切换胶囊，覆盖所有度量列）。
2. **高管级 KPI Stage**：
   - 单行无业务分组（即使带单期 `clock` 列或单维已筛定）自动进入 KPI 视图；
   - 大号等宽数字排版 + 若存在 `payload.comparison` 直接内联语义色差值徽标（如 `+3.4%` / `−0.8 pp`）与对照标签；
   - 可下钻 KPI 用细腻的悬停/角落 `查看构成明细` 微操作取代丑陋的蓝色下划线超链接。
3. **图形化对比编码（让 `compare_to` 真正惊艳）**：
   - **时间趋势 + `yoy`/`mom`**：自动在同一坐标系内叠加**对照期虚线（ghost line）**与当期实线，读数卡并排给出当期、同期与差值；
   - **分类排行 + `comparison`**：自动提供「分组对比柱」或「发散差值条」图形化呈现，同时可在下方/切换查看精炼 `ComparisonTable`（彻底改变原来把对比表硬塞在工具栏顶部的倒置布局！）；
   - **双量纲组合（`stock` + `flow` / `stock` + `rate`）**：`flow` 画柱、`stock`/`rate` 画线，左右 Y 轴带清晰单位/指标标题与对应系列色标，拒绝无标题双轴。
4. **真·热力矩阵（`MatrixStage`）**：
   - 对数值单元格施加克制的感知热力底色渐变（区分正负色阶），固定首列与表头，行/列十字悬停高亮，清晰区分真实 `0`、`—`（空值）与 `🔒`（匿名遮蔽）。
5. **诚实治理视觉与 WCAG ≥ 3:1 色板**：
   - 升级 `design_tokens.ts` 为浅/暗双主题独立调校、全部满足 WCAG ≥ 3:1 对比度的专业图表色板 + 语义色（正/负/对照/基准）；
   - `RankRows` 为比率/均值类指标绘制贯穿条形图的虚线**「整体基准」参考线**；
   - `cell.suppressed` 在图表、排行条、读数卡与表格中统一呈现明确受保护标记与说明，绝不伪装成数据缺失；`meta.censored_counts` 在趋势图尾部附带清晰未满期视觉标注。

### 3.3 模块化拆解 `CrystalBoxCard` 与全能 MCP Widget
- 将 1,934 行 `CrystalBoxCard.tsx` 拆分为干净模块：`CardHeader`、`CardToolbar`、`KpiStage`、`ChartStage`、`MatrixStage`、`TableStage`、`ComparisonPanel`、`CaliberDrawer`，统一采用与 `web` 一致的毛玻璃浮层与圆角体系；
- **收敛 `tile` 模式视觉噪音**：`variant="tile"` 不在底部常驻渲染 `CaliberDrawer`（改为卡片头/菜单按需弹出口径说明），真正达到高管上会级清爽度；
- **补齐表格与全屏体验**：表格支持固定首列、行悬停、快速表内筛选（>15 行）、单值复制；Web 与 MCP 全屏按钮真正进入全屏预览对话框/宿主全屏；
- **MCP Widget（`web/src/widgets/`）完整平权**：
  - `CrystalBoxCard` 绑定 `key={state.payload.run_id}` 彻底杜绝跨查询状态串台；
  - 服务端在 `_meta.widget_context` 下发当前卡片的受治理维度列表（中文名 + `ordered_values`），让 MCP Widget 拥有完整的中文维度切换器；
  - 内置轻量视觉时钟菜单（最新 / 近 3·6·12 月 / 今年以来 / 指定月与区间），无需手敲文本；
  - 支持 `compare_to`（同比 / 环比）与 `sort` / Top N 确定性零 LLM 重算；
  - 修复全屏 Promise 拒绝处理、浮层 Portal 防 iframe 裁切、响应 `containerDimensions`、统一错误解析、真实反映沙盒下载状态，并为可下钻卡片提供克制的“需在 Web 控制台查看实名明细”提示。

---

## 六、Stage 4 · Web 控制台第一性原理重塑、视觉美学与文档真相归位

### 4.1 设计系统升级、外壳重构与术语大一统
- **清退 13+ 死原语与重型死依赖**：
  - 移除 `web/package.json` 中未使用的 `@xyflow/react` 与 `react-grid-layout`；删除 `web/src/styles/app.css` 27 行死 `.react-grid-item` CSS；清理全部零调用 PA v2 原语与导出（`notebook.tsx`、`stepper.tsx`、`color-scale.tsx`、`color-pill.tsx`、`autocomplete.tsx`、`editable-text.tsx`、`frame.tsx`、`input-group.tsx`、`popover-list.tsx`、`echo_pill.tsx`、`filter_chip.tsx`、`member_icon.tsx`、`StageAside`、`ProfileAside` 等）。
- **确立三层图底视觉美学**：
  - 内容区以柔和画布底色（`bg-app-background`）托举纯白/深灰精致卡片（`bg-surface-primary` + 细腻阴影与 1px 描边），彻底告别白底白卡平铺感；统一全站卡片圆角（`rounded-xl`）、统一分段控制器与胶囊原语、统一毛玻璃浮层。
  - 修复 `/studio` 与 `/boards/$boardId` 0px 外边距与嵌套 `<main>` 结构缺陷；统一侧栏快捷键为单一 `Cmd/Ctrl + B`（或 `[`）并同步 `ShortcutsDialog`。
- **丰满导航与命令面板**：
  - 侧栏增加「常用/最近看板」快捷列表与底部「当前数据水位」状态胶囊；
  - `Cmd+K` 命令面板在零输入时立即展示推荐操作、最近看板、常用官方视图与业务术语搜索。
- **全站术语唯一真源**：统一使用 **`AI 助手`**、**`指标`**、**`视图`**、**`看板`**、**`定格快照` / `动态追踪`**，彻底消灭 `Agent` / `制品` / `自定义锁钉` / `卡片舞台` 等工程词混杂。

### 4.2 探索工作台（`/studio`）—— 宁静、强大的代数人机共创台
- **从 8 层叠床架屋收敛为 2 层清朗布局**：
  - **顶栏一条轻量代数查询带（Query Ribbon）**：组织范围 · 观察时钟 · **对比开关（无 / 同比 / 环比 / 切片对照）** · 分组维度 · 筛选（**原生支持包含与排除 `neq` / 数值比较，绝不覆盖 AI 生成的排除条件**）· **排序与 Top N（全部 / Top 10 / Top 20 / 升序降序）** · 指标增删编辑器（在当前活卡片上直接增删/重排指标！）；
  - **卡片历史轨道（Exploration Trail）**：保存当前会话探索过的卡片栈，支持一键回退/前进与切换对比，URL 同步关键状态；
  - **AI 助手与舞台活感知**：打开卡片或切换组织范围后，AI 对话输入框自动挂出可一键取消的“当前视图上下文”微芯片，无需手动点按钮交棒；示例提问由当前加载语义包的官方视图动态推导（零硬编码 Demo 文本）；发送失败保留用户输入草稿；删除会话前弹出确认。
  - **全面声明式维度目录**：`dimension_catalog.ts` 100% 改为消费 `WorkspaceSource.org_hierarchy` / `hidden` / `display_order`，删除全部硬编码列名常量。
  - **人性化 `CrystallizeDialog`**：强制检查/建议干净业务 `snake_case` ID（禁止静默认证 `view_xxxxxxxx`！）、支持 `primary_measure` 与默认版本 `"1"`、提供可视化点击选择字面量提参（从步骤字面量列表点选，无需手背节点 ID！）与点选结果单元格作为多条回归断言。
  - **专业合规 `RecordsSheet`**：顶部醒目受控审计提示条（替代裸版本号哈希）、表内实时搜索、列头排序、固定首列身份标识、直接页码跳转。

### 4.3 看板与定稿汇报（`/boards`）—— 高管级画布与非破坏性汇报流
- **真·12 列交互式网格（原生 CSS Grid + Pointer 拖拽/缩放，零三方水合风险）**：
  - 真正同时渲染 `gridColumn`（`x`/`w`）与有序行布局（`y`/`h`），编辑态瓦片顶栏提供直观拖拽手柄实现自由拖放排序，右侧/底部提供流畅宽度（1/4 · 1/3 · 1/2 · 2/3 · 整行）与高度档位切换，并支持撤销。
- **高管级瓦片与编排体验**：
  - 紧凑 KPI 瓦片采用大字无多余顶栏噪点设计；图表瓦片去掉双层边框与底部常驻口径抽屉（口径收进顶栏图标按需查看）；放大弹窗消除双标题；
  - Markdown 块支持无标题栏的“章节标题 / 洞察批注”极简模式与双栏实时预览编辑；
  - **非破坏性「另存为定稿汇报副本」**（保护日常经营看板不被覆盖，同时保留原地冻结选项）；
  - **智能整板视口控制（URL 同步）**：切换观察月份时，**单点瓦片切到该月，趋势瓦片自动以该月为锚点平移其原有时间窗**（绝不再把趋势图压扁成单点！）；增加整板同比开关；
  - **一键批量漂移体检与升级** + 修复 `DriftCompareSheet` 复用 `formatMeasureDelta`（`pp` + 百分比 + 语义色）；
  - **高管演示/全屏模式** + 复制分享链接 + 复制看板 + 看板画廊展示直观概览与预设选择。

### 4.4 指标与资产中心（`/units`）—— 完整 `Metric × View × Board` 枢纽
- **补齐缺失本体页签**：`官方视图` · `官方指标` · `我的指标（个人草稿/派生）` · `已存视图` · `业务术语` · `数据源`；
- **预跑口径卡 + 交互式血缘图**：点击任意指标/视图展开右侧详情抽屉，直接呈现无需执行即可预览的静态 `CaliberCard` 公式、**纯 SVG 交互式上下游血缘图**（数据源 → 基础指标 → 复合指标 → 官方视图 → 引用看板）与反向影响列表；
- **可操作资产管理**：`我的指标` 支持直接运行、查看派生 Diff、修订或转正认证；`已存视图` 的 `可升级` 徽章可直接打开漂移对比抽屉并升级，支持编辑标题/可见性与带撤销的归档；`数据源` 升级为结构化字段字典与治理矩阵（标明字段类型、量纲、有序枚举、k-匿名、安全切片与受限原因）。

### 4.5 系统管理（`/admin`）与认证（`/login`、`/consent`）
- 删除僵尸 `缺口反馈` 页签；
- **`GovernancePanel` 升级为 v3.6 治理与发布驾驶舱**：全部中文化、展示各源 `k_anonymity` / 安全切片 / 敏感域矩阵、语义包健康统计（官方指标数 / 视图数 / 断言数 / 隔离异常单元）与历史账本状态；
- **`AuditUsagePanel` 升级为合规审计台**：展示真实成员姓名与邮箱、清晰展示当前激活成员筛选芯片、中文敏感域与错误说明、新增「实名下钻专项合规」筛选与 CSV 导出；
- **认证与账户页统一**：修复 `AccountDialog` 诚实角色说明与敏感域标签（直接读取策略声明的中文名）、`ApiKeysDialog` 增加一键复制 MCP 客户端配置（Cursor / Claude Desktop / Codex JSON）、统一 `LoginPage` 与 `ConsentPage` 视觉语言（去掉孤立衬线字体）。

### 4.6 仓库文档与插件真相归位
- 按当前最终架构重写以下过期文档，确保与代码 100% 单一真源一致：
  - `AGENTS.md`、`README.md`
  - `docs/metric_architecture.md`、`docs/time_contract.md`、`docs/presentation_contract.md`、`docs/storage_model.md`、`docs/ui_spec.md`
  - `plugins/pa/.codex-plugin/plugin.json`（更新能力与描述，准确反映 5+1 代数探索、定义指标、对比分析与看板编排能力）。

---

## 七、每阶段强制验收门禁

每个 Stage 完成后必须经过：
1. 主编排者（Gemini）逐文件深度代码与架构审验（查安全、查 SSOT、查第一性原理、查边界遗漏，发现问题立刻闭环修复）；
2. `bun run check` 全绿零警告（Biome、Ruff、tsc、前端与内核架构护栏、全部 Bun / Node 24 / Python 单测、全量构建含单文件 Widget、开源边界校验）；
3. `uv run demo/generate_demo_data.py && bun run validate-package demo --data-dir data/demo_semantic_data` 在 Bun 与 Node 24 双运行时一致通过；
4. Stage 3 & Stage 4 额外通过 `bun run test:e2e`（Playwright 真实 Chromium 全链路验收）及真实页面视觉/交互检查；
5. 每 Stage 通过后在本地分支 `feat/artwork-architecture-overhaul` 做清晰原子提交（全部完成且经用户确认后再推送/开 PR）。
