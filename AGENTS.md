# PA Studio 仓库约定

PA Studio 是 People Analytics 语义分析工作台与服务。公开仓库只维护通用产品核心与 `demo/` 虚构语义包。企业字段映射、业务口径、真实组织、术语、评测与部署配置放在外部私有适配仓库。

## 架构边界

- 内嵌 DuckDB 直读单张宽事实表。跨事实指标先按正式指标依赖图分别聚合，再对齐维度键并重算。
- 唯一语义内核在 `packages/kernel`。`src/protocol/` 是封闭的线上合同目录，也收录数值、时点与归因的统一读法，只依赖自身与 zod，经 `@pa/kernel/protocol` 供浏览器使用。`src/engine/` 只在服务端运行，可以依赖 `protocol/`，反向连类型导入也禁止。`@pa/result-view` 与 `web/src/widgets/` 的合同只能来自 `@pa/kernel/protocol`。
- 账号、看板、审计、对话等控制台合同在 `server/src/protocol/`，经 `@pa/server/console-protocol` 供 `web/src` 其余各层使用。该目录同样封闭，只依赖自身、zod 与 `@pa/kernel/protocol`。进入结果卡或 MCP App 的字段才属于内核协议。
- 数据源、官方指标、视图、组织映射与治理策略来自 `demo/` 形态的纯声明语义包，加载时严格校验依赖和引用。包内路径必须留在包目录。
- 数据发布按 Manifest v3 写入不可变版本目录，校验文件 SHA-256 后原子切换 `current`。读者绑定到一次解析得到的不可变目录。
- 业务数据按查看者的组织范围与数据权限包（按表授予非 PII 分析列、其中可查明细的列及单独授权的可展示 PII 列）裁剪；认证模式下管理员与普通用户均无隐式业务数据权限。管理员控制面（成员、数据权限包、组织目录、业务术语、数据与发布、使用记录）仅依赖控制面元数据与服务端解析标题，零权限包即可完整运行。实名明细只供受控单元格投影，禁止用于普通分组、缓存或持久化。
- MCP（`/mcp`）与 Web 智能体（`/api/agent/`）共用同一组内核数据工具、指令与治理膜，零数据特权。内置宿主仅可额外提供不触达内核数据的纯交互原语（如结构化追问与提案确认）。内置宿主的写操作只形成提案，由用户确认后以本人身份执行。MCP 写操作由外部宿主取得用户同意后直接执行。实名明细下钻只走控制台 App RPC，禁止进入智能体会话或模型上下文。语义查询不开放 SQL。

## 产品与持久化

- 指标负责计算，视图负责指标组合与查询条件，看板只编排已存视图和 Markdown。动态追踪和定格快照由口径、数据版本、观察时钟三项策略共同确定。
- `server/src/kernel` 负责服务编排。Web Server Functions 统一解析主体、校验输入并返回可传输结构。工具名称、权限和参数以 `server/src/kernel/tools.ts` 为准。
- 已发布 SQLite 迁移保持不可变。新增持久化需求使用顺序迁移。看板更新须保留不可用引用，定稿与升级不得悄然改变其他看板的锁定版本。

## 开发与校验

- 开发、构建、测试与生产统一使用根目录 `package.json` 指定的 Bun。内部包直接导出源码，只有 Web 生成 `web/dist`。Python 脚本声明 PEP 723 依赖，通过 `uv run` 执行。
- 语义成员、数据字段与领域源码路径使用 ASCII snake_case。React 组件使用 PascalCase。
- `web/src` 的功能目录互不导入。两处以上共用的领域模型与组件放在 `web/src/shared/`，它可以使用 `queries`、`ui` 与 `lib`，不得导入 `features` 或 `routes`。
- 共享色值维护在 `packages/result-view/src/tokens.css` 与 `design_tokens.ts`。结果卡通过 `CardHost` 向宿主借用重算、导出、复制等能力，不直接访问网络或剪贴板。控制台界面使用 `web/src/ui` 的设计系统原语，原生表单控件、分层依赖、跨功能导入和协议目录白名单由 `bun run check:architecture` 守护。
- React effect 依赖使用稳定引用或原始值。改动交互后先 `bun run build`，再运行 `bun run test:e2e` 通过真实浏览器验证，验收脚本运行的是 `web/dist`。
- DOM 交互测试用 `// @vitest-environment happy-dom` 按文件启用浏览器环境，SSR 用例单独成文件。抽跑多个 UI 测试文件用 `bun test --isolate=modules <文件…>`，避免复用依赖在首次导入时绑定的 DOM 环境。
- 在仓库根目录运行 `bun run check`。变更语义包或数据生成器后，再用真实生成的 Demo Parquet 运行 `bun run validate-package demo --data-dir data/demo_semantic_data`。
- 不修改或复制用户数据，不提交本机配置、密钥、数据库、Parquet、真实查询结果或未经审核的截图。注释与变更清理遵循[代码质量标准](docs/code_quality_standard.md)。
