# PA 仓库约定

PA 是人员分析语义服务。公开仓库只维护通用产品核心与 `demo/` 虚构语义包。企业字段映射、业务口径、真实组织、术语、评测与部署配置放在外部私有适配仓库。

## 架构边界

- 内嵌 DuckDB 直读单张宽事实表。跨事实指标先按正式指标依赖图分别聚合，再对齐维度键并重算。
- 唯一语义内核在 `packages/kernel`，浏览器共享类型只从 `@pa/kernel/protocol` 导出，须能在浏览器运行。数据源、官方积木、组织映射与敏感域来自 `demo/` 形态的纯声明语义包，加载时严格校验依赖和引用。包内路径必须留在包目录。
- 数据发布按版本写入，原子切换 `current`。读者绑定到一次解析得到的不可变目录。
- 组织范围与敏感域按查看者权限裁剪。实名明细只供受控单元格投影，禁止用于普通分组、缓存或持久化。
- MCP（`/mcp`）与 Web 智能体（`/api/agent/stream`）共用同一组内核模型工具与指令，没有额外特权。实名明细下钻只走控制台 App RPC，禁止进入智能体会话或模型上下文。语义查询不开放 SQL。

## 开发与校验

- TypeScript 使用 Bun 开发和构建，生产运行时为 Node 24。Python 脚本声明 PEP 723 依赖，通过 `uv run` 执行。
- 语义成员、数据字段与领域源码路径使用 ASCII snake_case。React 组件使用 PascalCase。
- 共享色值维护在 `packages/result-view/src/tokens.css` 与 `design_tokens.ts`。React effect 依赖使用稳定引用或原始值。改动交互后通过真实浏览器验证。
- 在仓库根目录运行 `bun run check`。变更语义包或数据生成器后，再用真实生成的 Demo Parquet 运行 `bun run validate-package demo --data-dir data/demo_semantic_data`。
- 不修改或复制用户数据，不提交本机配置、密钥、数据库、Parquet、真实查询结果或未经审核的截图。注释与变更清理遵循[代码质量标准](docs/code_quality_standard.md)。
