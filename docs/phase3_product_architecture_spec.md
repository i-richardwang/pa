# PA Next Phase 3 产品架构与单内核收编规格

## 1. 背景与定位

Phase 1–2A 已经交付并验证了 PA Next 的分析底座：
- **微内核 `@pa/kernel` (v3.6)**：有类型语义计算图、两条膜分层、三条封闭世界公理、物理 Schema 与活治理策略正交分离、时间代数（`τ` 时钟 / `t₀` 右删失 / 三枚独立图钉）、无损双向相变（`Crystallize` ↔ `Fork + Diff`）与确定性中文白话叙述；
- **服务端运行时 `server/src/kernel/`**：版本化原子发布加载、DuckDB/Parquet 物理类型实证、受控单元格实名下钻、5+1 正交工具与行为引导式报错（`retry_with_fix` / `stop_and_explain`）；
- **水晶盒组件 `@pa/result-view`**：信任徽章、派生 Diff 条、治理水位条、原生 ECharts 图表/表格切换与可折叠白话口径清单。

**Phase 3 的目标**，是彻底抛开 PA v2“选已有指标 → 点维度 → 加筛选”的传统 BI 历史包袱，以 `@pa/kernel` 为**全仓唯一内核**，交付完整的 AI-Native 水晶盒产品形态，包括：
1. **零特权对称的 Agent 解耦架构**（外部 MCP Agent 与内置 Web Agent 共享同一层工具膜）；
2. **真正“活”起来的水晶盒交互**（MCP App 与 Web 共享亚秒级胶囊微调、单点↔趋势升维、派生基线并排对比）；
3. **三正交对象驱动的极简 Web 控制台**（`Unit` / `Artifact` / `Board` + 三图钉画布与上游漂移体检）；
4. **彻底退役 PA v2 旧引擎**，实现单内核、单包格式、单 MCP 端点的纯粹架构。

---

## 2. 三条产品架构公理

与微内核的治理公理一脉相承，Phase 3 全部产品与工程决策受以下 **3 条公理**约束：

### 公理 P1 · 零特权对称（One Tool Membrane）
> **内置 Web Agent 与外部 MCP Agent 在能力、指令、权限、审计与隐私隔离上 100% 对称。**

- 两者调用**完全同一份 `KernelToolSurface`**（同一组工具定义、同一份 JSON Schema、同一段通用系统指令、同一套引导式报错）；
- 内置 Web Agent **不拥有任何私有后门、隐藏 SQL 通道或额外特权**；对公共协议或引导报错的任意一次改进，外部 MCP 与 Web 内置体验同步受益；
- **PII 空气隔离铁律**：`inspect_records` 仅通过 Web 控制台专属 App RPC 提供（绝不注册到 `/mcp` 或 MCP Widget，也不进入前端 Query/Mutation 缓存），永不暴露给任何 LLM；逐人实名记录只走受控 Web 响应直达组件局部状态，**永不进入模型上下文、工具回执文本、前端缓存或对话持久化表**。

### 公理 P2 · 交互双轨分离（Deterministic Fast-Path vs Agentic Structural Edit）
> **参数、时点、升维、基线对比、三钉重放与实名下钻走确定性直算；只有改变分析图结构时才唤起 Agent。**

- 人类在卡片上点胶囊改参数、切换观察时点、把单点一键展开为近 12 个月趋势、拉出 🔵 派生 vs 🟢 官方基线对比、导出聚合 CSV 或在画布上拨动三枚图钉，全部由前端直调确定性接口（Web RPC 或持 `_meta.widget_token` 的 MCP App `callServerTool`），实名明细下钻则仅通过 Web 控制台专属 App RPC 直调，**零 LLM 延迟、零幻觉风险**；
- 当用户需要改变分析图拓扑（叠加对照组、关联新过程域、新增派生过滤条件），点击「让 Agent 调整」，将当前结果的紧凑结构句柄（`run_id`、`unit_id`、`clock`、`params`）注入 Agent 对话，由 Agent 通过 `analyze(mode: "fork" | "compose")` 完成结构修改。

### 公理 P3 · 唯一内核与三正交对象（One Kernel, Three Objects）
> **全仓只保留 `@pa/kernel` 一套分析引擎；产品世界严格收束为 `Unit` · `Artifact` · `Board` 三个正交对象。**

| 对象 | 回答的问题 | 生命周期与形态 | 替代的 v2 旧概念 |
|---|---|---|---|
| **`Unit`（口径积木）** | **怎么算？** | `Draft 🟣` → `Derived 🔵` → `Certified 🟢`（含版本、参数定义与回归断言） | `Metric` / `Dataset` 指标字典 |
| **`Artifact`（水晶盒卡片）** | **某次分析被三枚图钉如何钉住？** | 引用一个 `Unit`（或内联草稿）+ 独立三图钉（📌口径 · 📌账本 · 📌时钟） | `Report` / `ReportVersion` |
| **`Board`（画布 / 汇报）** | **多张卡片如何组织成经营看板或定稿汇报？** | 排版若干 `Artifact` 瓦片与 Markdown 叙事块，支持全页组织/时钟覆写、一键经营/定稿预设与上游漂移体检 | `Board` / `Tile` |

---

## 3. 对称解耦架构：One Tool Membrane

```mermaid
flowchart TB
    subgraph Core["核心域（零 LLM 依赖 · 零传输耦合）"]
        K["@pa/kernel v3.6\n类型检查 · 治理公理 · SQL 编译 · DuckDB 执行"]
        KS["KernelService\nCatalog/Policy · OrgDirectory · Store · Audit"]
        K --> KS
    end

    subgraph Membrane["单一工具膜 · server/src/kernel/tools.ts"]
        TS["KernelToolSurface\n统一 Schema · 统一通用指令 · 统一引导式报错 · 可见性分层"]
        KS --> TS
    end

    subgraph Consumers["三类对称消费者"]
        MCP["/mcp · 外部 MCP 协议壳\n(~60 行注册 + MCP Apps Widget)"]
        AGENT["server/src/agent/ · 可插拔内置 Web Agent\n仅依赖 KernelToolSurface + AgentModelProvider"]
        UI["Web RPC & App-only 直算通道\n胶囊重算 · 基线对比 · 三钉重放 · 实名下钻"]
    end

    TS -->|"visibility: model"| MCP
    TS -->|"visibility: model"| AGENT
    TS -->|"visibility: app"| MCP
    TS -->|"visibility: app"| UI
    KS -->|"画布/目录/管理 CRUD"| UI

    EXT["外部 AI 客户端\n(Claude / ChatGPT / Cursor 等)"] --> MCP
    WEB["PA Web 控制台\n(水晶盒 · 画布 · 积木库 · 管理)"] --> UI
    WEB -.->|"可选配置 LLM 时启用\n无配置时优雅降级"| AGENT
```

### 3.1 工具可见性与分工矩阵

`server/src/kernel/tools.ts` 是全部工具的**唯一事实来源**，按可见性严格分层：

| 工具名 | 可见性 | 所属路径 | 职责与安全边界 |
|---|---|---|---|
| `discover_workspace` | `model` | 外部 MCP & 内置 Agent | 返回当前 `Principal` 可见数据源、字段、水位、🟢 认证积木、已保存制品与通用协议说明 |
| `analyze` | `model` | 外部 MCP & 内置 Agent | 运行 `certified` / `fork` / `compose`，仅返回聚合结果与白话口径；失败返回 `{ code, disposition, next_action }` |
| `crystallize` | `model` | 外部 MCP & 内置 Agent | 管理员将草稿/派生升参数并逐条过回归断言，凝结为不可变 🟢 认证积木 |
| `manage_artifacts` | `model` | 外部 MCP & 内置 Agent | 以三枚图钉保存、列出、体检漂移、按钉重跑与归档 `Artifact` |
| `show_crystal_card` | `model` | 外部 MCP & 内置 Agent | 触发前端渲染 `CrystalBoxCard`（MCP 走 `_meta.payload`；Web Agent 走 SSE `card` 事件） |
| `rerun_card` | `app` | 仅前端（MCP Widget 需持 `_meta.widget_token` & Web RPC） | 基于既有 `run_id` 的图与权限重验，覆盖 `clock` 或 `params` 执行确定性亚秒级重算，返回新 `CrystalBoxPayload` |
| `compare_baseline` | `app` | 仅前端（MCP Widget 需持 `_meta.widget_token` & Web RPC） | 对 🔵 派生 `run_id`，按同一 `clock` 与重叠 `params` 重跑父级 🟢 官方积木，返回并排基线结果与数值 Delta |
| `inspect_records` | `web-rpc` | 仅 Web 控制台 App RPC（绝不注册到 `/mcp` 或 MCP Widget） | 受控单元格实名分页下钻；逐人明细仅写入受控 Web 响应与组件局部状态，永不缓存、永不进入智能体或模型上下文 |
| `export_csv` | `app` | 仅前端（MCP Widget 需持 `_meta.widget_token` & Web RPC） | 导出聚合结果为 CSV；经 `k_anonymity` 遮蔽的单元格保持 `—`，绝不导出原始未遮蔽值或逐人明细 |

### 3.2 内置 Web Agent 模块解耦规范 (`server/src/agent/`)

为避免任何耦合或厂商绑定，`server/src/agent/` 遵循以下硬边界：
1. **单向依赖**：只导入 `KernelToolSurface`、`Principal` 和自有的 `AgentModelProvider` 接口；**禁止直接导入 `@pa/kernel` 编译器、`DuckDB` 或 `KernelStore` 内部实现**。
2. **极简模型提供者抽象 (`AgentModelProvider`)**：
   - 默认实现为通用 OpenAI-compatible Chat Completions SSE 客户端（支持 `baseUrl`、`apiKey`、`model`、`reasoningEffort` 环境变量配置）；
   - 替换内部企业模型网关或新增其他协议，只需实现一个 `streamTurn(messages, tools, signal)` 方法。
3. **无模型配置时的优雅降级**：
   - 当未配置 `PA_AGENT_API_KEY` / `PA_AGENT_BASE_URL`（或显式关闭）时，服务端正常启动，Web 控制台自动隐藏对话输入框，工作台平滑呈现为“快速选择 🟢 官方积木 / 打开已保存水晶盒卡片并点胶囊微调”模式，零报错、零残缺。
4. **流式事件契约（Web SSE）**：
   - 仅向外推送 5 种纯语义事件：`text_delta`、`tool_status`（工具名与进度，不泄露内部 SQL）、`card`（由 `show_crystal_card` / `analyze` 产出的 `CrystalBoxPayload`）、`error`、`done`；
   - 支持单轮最大步数上限（如 10 步）与 `AbortSignal` 随时中止。
5. **会话隐私边界**：
   - 若持久化对话历史（`kernel_agent_session` / `kernel_agent_turn`），仅存用户问题、助手文本与 `run_id` 引用；打开历史会话时通过 `KernelService.getCrystalPayload(principal, run_id)` **按当前实时权限和活治理策略重新校验后渲染**，确保权限收紧后旧会话同样无法越权回看。

---

## 4. 「活水晶盒」交互规格（MCP App 与 Web 100% 共享）

[CrystalBoxCard.tsx](../packages/result-view/src/components/CrystalBoxCard.tsx) 与宿主封装（[crystal_widget.tsx](../web/src/widgets/crystal_widget.tsx) 及 Web 页面）遵循统一的四段式活体验：

### 4.1 `rerun_card`：零 LLM 延迟的胶囊微调与时间升维
- **后端契约**：`KernelService.rerunCard(principal, { run_id, clock?, params? })`
  1. 校验 `run_id` 归属（同用户或来自该用户有权读取的共享 `Artifact`），取出原始 `unit_json` 与基准 `clock` / `params`；
  2. 将变更的 `clock` / `params` 合并后，**重新走完整静态类型检查 + 当前实时 `Principal` 权限 + 当前活 `GovernancePolicy` 执行**（绝不跳过检查或复用旧权限）；
  3. 写入新的 `kernel_run` 并审计，返回完整 `CrystalBoxPayload`（含新 `run_id`、更新后的图表数据、白话口径与水位）。
- **前端胶囊交互**：
  - **参数胶囊**：按参数类型呈现友好控件（枚举下拉、年月选择器、数字/文本输入），确认即调用 `rerun_card`；
  - **观察时点胶囊 + 一键趋势升维**：
    - 支持修改单点日期/月份；
    - 当当前卡片为单点（`point` / `latest`）时，提供一键开关 **「展开为近 6 / 12 个月趋势」**（自动构造 `range` 时钟并重算，直接把 KPI 卡/柱图无损升维为 ECharts 时间序列折线图），反之亦可一键折叠回单点。

### 4.2 `compare_baseline`：🔵 派生卡片一键对比 🟢 官方基线
- **后端契约**：`KernelService.compareBaseline(principal, { run_id })`
  1. 仅对 `trust_badge === "derived"` 且存在 `parent_id` / `parent_version` 的运行可用；
  2. 定位父级 🟢 官方单元，沿用本次运行的 `clock` 与参数交集，在当前 `Principal` 实时权限下执行；
  3. 返回 `{ baseline: CrystalBoxPayload, delta_summary }`（当单行或按共享维度键可对齐时，自动附带指标差值与变化幅度）。
- **前端呈现**：
  - 在 🔵 卡片的 `DiffBanner` 右侧提供 **「对比官方基线」** 按钮；
  - 展开后并排展示「官方基线（🟢 vN）」与「当前派生（🔵）」的核心数值与 Delta，让管理层一眼看清“我改的这 1 处条件，到底把官方指标拉高还是拉低了多少”。

### 4.3 「让 Agent 调整」上下文交棒
- 任意水晶盒卡片右上/胶囊栏提供 **「让 Agent 调整」** 动作：
  - **Web 控制台**（已启用内置 Agent）：将 `{ run_id, title, trust_badge, unit_id, unit_version, clock, params }` 挂为当前对话的附加上下文芯片，聚焦输入框等待用户一句自然语言指令（如“剔除入职不满半年的新人”或“按职级拆开看”）；
  - **MCP App 宿主**：若宿主支持 `sendMessage` 则直接发送附带 `run_id` 的续问上下文，否则一键复制紧凑指令供用户粘贴继续对话。

---

## 5. Web 控制台信息架构（告别 v2 表单）

抛弃 v2 的 `Explore / Reports / Boards / Catalog / Admin` 五页与传统指标点选表单，收束为 **4 个高度正交的一级入口**：

### 5.1 工作台（`/studio`，默认首页）
- **双栏水晶盒布局**：
  - **左侧 · 探索流**：内置可插拔 Agent 对话流（展示思考/工具进度与紧凑回复，点击任意历史分析卡片芯片即在右侧聚焦）；若未配置 LLM，左侧自动切换为「官方积木速选 + 我的近期卡片」列表；
  - **右侧 · 活水晶盒主舞台**：全幅渲染当前 `CrystalBoxCard`（ECharts 图表/表格、胶囊微调、单点↔趋势升维、官方基线对比、单元格实名下钻抽屉、展开完整计算配方）；
  - **主舞台顶部 3 个动作**：
    1. **「存为卡片」**：弹出极简三图钉选择器（📌 口径跟随/锁定 · 📌 账本最新/封存 · 📌 时钟滚动/固定），保存为 `Artifact`（支持直接加入某张画布）；
    2. **「凝结为官方积木」**（管理员可见，仅 🟣/🔵 出现）：可视化引导提参（点选字面量升参数）+ 自动预填当前结果为回归断言 + 一键运行 `crystallize` 发布为 🟢；
    3. **「导出 CSV」**：导出已过 `k_anonymity` 保护的聚合表。

### 5.2 画布（`/boards`）
- 统一承载 **经营看板** 与 **定稿汇报**，拒绝概念割裂：
  - 新建画布时直接提供两枚场景预设（底层仅是三图钉默认组合，随时可逐卡微调）：
    - **经营看板**：每张卡默认 `口径=跟随最新 · 账本=最新 · 时钟=相对滚动最新`；
    - **定稿汇报**：全页一键封存为 `口径=锁定当前版本 · 账本=锁定当前发布版本 · 时钟=固定当前时点`。
  - **画布顶栏**：支持授权范围内的临时组织过滤覆写与全局观察时点试看（仅改变视口重算，不破坏定稿锁定）；
  - **上游漂移体检**：若画布中存在锁定旧版官方口径或旧账本的卡片且上游已更新，瓦片右上角亮起轻柔漂移提示徽标；点击打开 **漂移对比抽屉**——顶部显示结构化 Diff，主体左右双栏并排渲染「锁定旧版结果」与「最新口径/账本试跑结果」，底部一键 **「升级此卡片锁定版本」** 或 **「保持历史锁定」**。

### 5.3 积木库（`/units`）
- 取代旧版“数据字典”，分 3 个清晰标签：
  1. **🟢 官方认证积木**：按业务主题浏览所有 `certified` 单元，展示版本、参数、白话口径步骤、回归断言通过状态与依赖血缘；提供 **「立即查看」**（打开活水晶盒）与 **「基于此派生」**（带上下文进工作台交棒 Agent）；
  2. **数据源与治理策略**（按当前 `Principal` 权限自动裁剪）：只读透明呈现物理字段、数据水位、实体角色、安全切片维度、最小样本阈值与关联业务术语；
  3. **我的草稿与卡片**：管理本人与团队共享的 `Artifact` 及 🟣/🔵 单元。

### 5.4 系统管理（`/admin`，仅管理员）
- 完整复用现有管理交互体验，底层数据源全部切到 `KernelService`：
  - **用户与权限**：组织树范围（来自新的 `KernelOrgDirectory`）+ 敏感域授权（直接读取活 `GovernancePolicy` 声明的敏感域清单）+ `restricted_detail` 实名下钻开关；
  - **发布与策略状态**：查看当前生效的不可变发布目录、各源数据水位与历史保留账本版本；
  - **API Keys / 业务术语 / 反馈 / 审计用量**（审计用量直读 `kernel_audit_log`）。

---

## 6. 存储扩展（Migration `0009_phase3_boards_and_agent.sql`）

严格遵守既有迁移不可变原则（**不修改 `0007_kernel_v3.sql` 与 `0008_kernel_v33.sql`**），在 `0009` 中仅新增两张画布表与两张轻量对话表：

```sql
-- 画布 / 汇报（取代旧 v2 board）
CREATE TABLE kernel_board (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  preset TEXT NOT NULL DEFAULT 'dashboard' CHECK(preset IN ('dashboard', 'report')),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared')),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_board_owner ON kernel_board(owner_id, archived_at, updated_at DESC);

-- 画布瓦片：引用三图钉 Artifact 或纯叙事 Markdown 块
CREATE TABLE kernel_board_tile (
  id TEXT PRIMARY KEY NOT NULL,
  board_id TEXT NOT NULL REFERENCES kernel_board(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('artifact', 'markdown')),
  artifact_id TEXT REFERENCES kernel_artifact(id),
  markdown_text TEXT,
  layout_json TEXT NOT NULL CHECK(json_valid(layout_json)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (kind = 'artifact' AND artifact_id IS NOT NULL AND markdown_text IS NULL) OR
    (kind = 'markdown' AND markdown_text IS NOT NULL AND artifact_id IS NULL)
  )
);
CREATE INDEX kernel_board_tile_board ON kernel_board_tile(board_id, position);

-- 内置 Web Agent 轻量会话（永不存逐人实名，仅存文本与 run_id 引用）
CREATE TABLE kernel_agent_session (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_agent_session_user ON kernel_agent_session(user_id, updated_at DESC);

CREATE TABLE kernel_agent_turn (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES kernel_agent_session(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  run_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(run_ids_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_agent_turn_session ON kernel_agent_turn(session_id, id);
```

---

## 7. 彻底退役 PA v2 与平台解耦清单

为彻底消除双引擎历史债务，在 Step 3 收官时完成以下清理与改接：

### 7.1 新增独立平台层 (`server/src/platform/`)
将原本寄生在 `packages/semantic` 与 `server/src/engine/` 中的通用基础设施抽离为无引擎依赖的轻量模块：
- `principal.ts`：`Principal`、`OrgScope`、角色与权限 DTO（脱离 `@pa/semantic`）；
- `errors.ts`：通用 HTTP/RPC 错误类型（`AuthError`、`ValidationError`、`NotFoundError`、`ConflictError`）；
- `resolve_inside.ts`：防路径穿越与符号链接解析工具（从 `server/src/engine/` 原样迁移）；
- `org_directory.ts`（`KernelOrgDirectory`）：直接基于 `KernelPackage` 各源声明的 `org_scope`（`org_column` / `dept_path_column`）从当前发布目录 Parquet 构建组织与部门路径索引，同时服务：
  1. `KernelService` 的 `deptPathIndex`（用于 `principalToViewer`）；
  2. 管理端权限配置组织树与画布组织过滤器。

### 7.2 现有通用服务平滑改接
| 模块 | 当前耦合点 | 改接方式 |
|---|---|---|
| `server/src/core/auth.ts` | 导入 `@pa/semantic` 权限 Schema 与 `SemanticCatalog` | 改为依赖 `server/src/platform/principal.ts` 与 `KernelService` 暴露的活敏感域清单 |
| `server/src/core/user_service.ts` | 用 `catalog.policies.sensitive_domains` 校验敏感域授予 | 改用 `policySensitivities(kernel.livePolicy())` 校验 |
| `server/src/core/terms_service.ts` | 校验关联成员是否在 `catalog.metrics / dimensions` 中 | 改校验是否在 `kernel` 的公开源、字段或 `certified` 单元中 |
| `server/src/core/usage_service.ts` | 读取旧 `query_run` / `usage_log` | 改直读 `kernel_audit_log` |
| `server/src/runtime.ts` | 同时打开 `engine` (v2) 与 `kernel` (v3) | 只打开唯一 `KernelService`（`packageDir` 直接指向语义包目录） |
| `web/src/routes/mcp.ts` | 指向旧 v2 `mcp_server.ts`；新内核挂在 `/mcp/v3` | `/mcp` 直接切换为 `serveKernelMcp`，移除 `/mcp/v3` 临时后缀 |

### 7.3 彻底删除清单（Step 3 终结双轨）
- `packages/semantic/`（整个包及 `package.json` workspace 引用）
- `server/src/engine/`（旧 DuckDB v2 查询引擎、v2 包加载器、v2 指标编译、v2 实名投影）
- `server/src/capabilities/registry.ts`、`server/src/interfaces/mcp_server.ts`
- `server/src/core/{query_service,report_service,board_service,catalog_service,result_presentation}.ts`
- `server/src/cli/{migrate_package,package_migration,v1_*}.ts`（同时将 `validate_package.ts` 升级为校验 `@pa/kernel` 语义包）
- `web/src/features/{explore,reports,boards,catalog}/`（由新 `studio / boards / units` 替代）
- `web/src/widgets/{result_widget,records_widget}.tsx`（统一为 `crystal_widget.tsx`）
- `demo/{package.yml,policies.yml,datasets/,metrics/}`（将 `demo/kernel/` 升格为唯一的 `demo/` 示范语义包）

### 7.4 完整保留复用清单
- `packages/result-view/` 全部设计 Token（`tokens.css` / `design_tokens.ts`）、ECharts 渲染引擎与 `CrystalBoxCard`
- `web/src/ui/` 全部设计系统原语（`primitives/`、`kit/`、`shell/`）
- `web/src/features/auth/` 与 `server/src/core/{auth,key_service,feedback_service}.ts`
- `server/src/storage/`（SQLite + 增量迁移器；已有迁移 `0001`–`0008` 保留不动，避免老库报错）

---

## 8. 分阶段实施路线与验收门禁

严格按照**“先点亮活水晶盒 + 实战打磨 → 再重构完整 Web + 清退 v2”**的节奏拆分为 4 个清晰里程碑：

### Milestone 3.1 · 单一工具膜抽层 + 点亮活水晶盒（MCP 完整态）
- 抽出 `server/src/kernel/tools.ts`（`KernelToolSurface`），`mcp_v3.ts` 瘦身为纯传输注册壳；
- 在 `KernelService` 新增 `rerunCard`、`compareBaseline`、`exportCsv`，并在 `tools.ts` 以 `visibility: ["app"]` 暴露；
- 升级 [CrystalBoxCard.tsx](../packages/result-view/src/components/CrystalBoxCard.tsx) 与 [crystal_widget.tsx](../web/src/widgets/crystal_widget.tsx)：
  - 胶囊参数编辑 & 时钟编辑真重算；
  - 单点 ↔ 近 6/12 月趋势一键升维切换；
  - 🔵 派生卡片「对比官方基线」并排 Delta 视图；
  - 「让 Agent 调整」上下文交棒与聚合 CSV 导出。
- **验收门禁**：`bun run check` 全绿 + Playwright 真实浏览器端到端验收（点击胶囊重算、单点升维折线图、派生基线对比、受控下钻、0 控制台报错）。

### Milestone 3.2 · 公开示范包补全 & 真实业务包实战验证
- 扩充公开仓 `demo/` 虚构语义包（7 张示范数据源与 12 个认证单元）与数据生成脚本，完整覆盖组织人数与职级结构、月度人员流动、年度总离职与主动离职率、新员工 90 天流失与 12 个月留存（含转岗安全生存校验与右删失）、Q12 调研参与率与赞同率（含强匿名与最小样本量保护）、年末编制达成与缺口、以及跨过程域组织健康度快照全套场景；
- 升级 `validate-package` CLI 支持原生校验 `@pa/kernel` 语义包（Schema + 活策略 + 全量认证单元回归断言 + Parquet 物理类型实证）；
- 同步将外部私有企业语义包迁至 `@pa/kernel` v3 格式，通过统一 `/mcp` 内核入口在真实日常分析场景下验证手感与缺口。
- **验收门禁**：`bun run check` + 新版 `validate-package` 在真实生成 Demo Parquet 上零错误通过 + 公开仓边界扫描零泄露。

### Milestone 3.3 · 对称内置 Agent + 三图钉画布后端 + 平台解耦
- 新增 `server/src/platform/`（`principal`、`errors`、`resolve_inside`、`org_directory`）；
- 新增 `0009_phase3_boards_and_agent.sql` 迁移与 `KernelBoardService`（画布 CRUD、经营/定稿预设、全页覆写重跑、单卡漂移对比与一键升级）；
- 新增可插拔 `server/src/agent/`（对称调用 `KernelToolSurface`、OpenAI-compatible SSE 流式、PII 空气隔离单测、无配置优雅降级）；
- 将 `auth`、`user_service`、`terms_service`、`usage_service` 平滑改接到 `KernelService` 与 `server/src/platform/`。
- **验收门禁**：新增对称性安全回归测试（证明内置 Agent 无法调用 `inspect_records`、权限收紧后历史会话拒绝越权渲染、无 LLM 配置可正常启动），`bun run check` 全绿。

### Milestone 3.4 · PA Next 原生 Web 控制台重构 & 彻底退役 v2
- 落地 4 大新页面：`工作台 (/studio)`、`画布 (/boards)`、`积木库 (/units)`、`系统管理 (/admin)`，全部基于 `CrystalBoxCard` 与新 RPC/SSE；
- `/mcp` 统一由 `serveKernelMcp` 承接，删除 `/mcp/v3`；
- 按第 7.3 节彻底清理 `packages/semantic/`、`server/src/engine/` 与全部 v2 遗留代码和旧 `demo/` 资产，将 `demo/kernel/` 升格为唯一的 `demo/`；
- **最终验收门禁**：
  1. `bun run check`（Biome + Ruff + tsc + 架构检查 + 全量 Bun/Node 24 测试 + 开源边界检查）100% 通过；
  2. `bun run validate-package demo --data-dir data/demo_semantic_data` 通过；
  3. Playwright 真实浏览器跑通完整主流程（登录 → 工作台对话/官方积木运行 → 胶囊微调与单点升维 → 官方基线对比 → 实名下钻 → 三图钉保存与定稿画布 → 上游升级后漂移对比与一键升级 → 凝结新 🟢 积木）；
  4. 独立外部架构与安全审验（Codex）零 P0/P1 Go。
