# PA · People Analytics Service

PA 用单一语义内核（`@pa/kernel`）回答人员分析问题，Web 控制台、内置智能体与 MCP 客户端共用同一套授权、官方积木与工具合同。控制台由四个页面组成：工作台（对话或官方积木速选，生成可下钻的结果卡）、画布（由已存卡片拼成的动态画布与定稿汇报，带版本漂移提示）、积木库（官方积木、已存卡片与数据源）和系统管理（成员权限、治理与发布、业务术语、缺口反馈、审计与用量）。仓库附带的 Demo 使用确定性生成的虚构数据。

## 本地启动

需要 Bun 1.4.4、Node 24、uv。在仓库根目录运行以下命令。示例为首次部署创建管理员，密码由当前终端输入。

```sh
bun ci
uv run demo/generate_demo_data.py
bun run validate-package demo --data-dir data/demo_semantic_data
cp .env.example .env
```

在本地 `.env` 设置 `PA_AUTH_SECRET` 为 `openssl rand -hex 32` 生成的值，并保留该密钥供后续启动使用。以下命令适用于 Bash。

```bash
read -rs -p 'Admin password: ' PA_USER_PASSWORD && echo
export PA_USER_PASSWORD
bun run user:create admin@example.test Administrator admin
unset PA_USER_PASSWORD
bun run seed:demo admin@example.test
```

开发模式启动 TanStack Start（热更新，默认监听 `http://127.0.0.1:8788`）：

```sh
bun run --filter @pa/web dev
```

生产构建与 Node 24 启动：

```sh
bun run check
node --env-file=.env web/serve.js
```

打开 `http://127.0.0.1:8788`，默认进入工作台，`Cmd+K` 可搜索官方积木、画布和已存卡片。共享画布会随查看者权限重新计算。生成器默认发布最近五年的完整月份，设置 `PA_DEMO_AS_OF_MONTH=YYYY-MM` 可固定截止月。`bun run check` 包含格式、静态检查、类型检查、前端架构守卫、Bun / Node / Python 测试、全部构建和开源边界检查。完成构建后，使用 `bun run test:e2e` 启动隔离的临时服务并运行真实浏览器验收。可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定 Chromium，或执行 `bunx playwright-core install chromium`。

## 工作区结构

| 工作区 / 模块 | 职责 |
| --- | --- |
| `packages/kernel` | 语义内核：语义包加载与校验、逻辑图类型检查、DuckDB 执行、抑制与叙述；`@pa/kernel/protocol` 导出浏览器共享类型 |
| `packages/result-view` | CrystalBox 结果卡编译渲染与设计令牌 |
| `web/src` | TanStack Start SSR 控制台（工作台、画布、积木库、系统管理）、Server Functions、协议路由与单文件 MCP App 卡片 |
| `server/src/kernel` | 内核服务、模型工具膜、`/mcp` 服务、卡片动作、受控明细下钻与画布 |
| `server/src/agent` | 内置智能体：仅使用内核模型工具与指令，经 `/api/agent/stream` 以 SSE 推送 |
| `server/src/platform` | 主体、组织目录、治理发布与平台错误 |
| `server/src/core` | 账户、OAuth、API Key、术语、反馈与审计 |
| `server/src/interfaces` | `/mcp`、`/api/agent/stream`、OAuth 与探针协议处理器 |

SQLite 持久化账户、授权、已存卡片、画布与治理资产。`web` 由 TanStack Start 统一托管控制台页面、协议路由及单文件 MCP App 卡片，生产由 `node web/serve.js` 启动。私有业务口径和真实数据通过外部语义包与快照挂载。

## 单容器部署

先生成 Demo Parquet 并配置本地 `.env`。Compose 挂载只读语义包、只读快照目录及可写服务状态，容器入口为 `node web/serve.js`。首次部署可在构建后初始化账户与看板，再启动服务：

```bash
docker compose build
read -rs -p 'Admin password: ' PA_USER_PASSWORD && echo
export PA_USER_PASSWORD
docker compose run --rm -e PA_USER_PASSWORD server node server/dist/cli/create_user.js admin@example.test Administrator admin
unset PA_USER_PASSWORD
docker compose run --rm server node server/dist/cli/seed_demo.js admin@example.test
docker compose up -d
docker compose ps
```

已有状态目录或使用 `PA_ALLOW_OPEN=1` 本机免登录演示时，可直接执行 `docker compose up --build` 构建并启动。

`/readyz` 检查 SQLite 连接，并确认语义内核能从 `current` 发布目录加载语义包。`PA_SERVER_PORT` 控制宿主机端口，`PA_BASE_URL` 设为用户访问的完整源地址。对外部署使用 HTTPS 反向代理。本机免登录演示可留空密钥并设置 `PA_ALLOW_OPEN=1`，此模式使用本地管理员身份。

## 连接 MCP

在支持 Streamable HTTP 的客户端添加 `<PA_BASE_URL>/mcp`。选择 OAuth 2.0 时，客户端通过资源元数据发现授权服务器，完成浏览器登录并授权 `mcp` 作用域。使用 API Key 时，在控制台左上角账户菜单创建密钥，将其放入客户端的 `Authorization: Bearer <key>` 请求头。支持 MCP Apps 的客户端可打开 CrystalBox 结果卡。实名明细下钻只在 Web 控制台提供。

## 语义包

`demo/` 是公开的语义包示例：`catalog.yml` 声明数据源、列与组织口径，`policy.yml` 声明 PII、敏感域、k 匿名与安全切片等治理策略，`units/` 下每个文件是一个带断言的官方积木。私有适配仓库按同一结构维护语义包，校验后将 `PA_SEMANTIC_PACKAGE_DIR` 指向该包，`PA_SEMANTIC_DATA_DIR` 指向含 `current` 的发布目录：

```sh
bun run validate-package <package-dir> --data-dir <publication-dir>
```

内置智能体为可选项。设置 `PA_AGENT_BASE_URL`、`PA_AGENT_API_KEY` 与 `PA_AGENT_MODEL` 指向任一 OpenAI 兼容的 Chat Completions 接口后，工作台启用对话模式；留空时工作台以官方积木速选模式运行。
