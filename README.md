# PA Studio

PA Studio 是 People Analytics 语义分析工作台与服务。通过声明式语义包定义指标与口径，用视图组织一次分析，用看板编排日常经营与定稿汇报。工作台、内置 AI 助手和 MCP 客户端共用语义内核与查看者权限。公开仓库只附带确定性生成的虚构 Demo。

- 在 `/chat` 与 AI 助手对话，或在业务页面用 `Cmd/Ctrl+J` 打开右侧边栏，引用页面对象继续分析。
- 在 `/boards` 编排视图和文字，分享带观察条件的链接，或另存一份锁定口径、数据版本和时点的汇报。接收者仍按自己的权限运行。
- 在 `/explore` 打开官方视图、管理已存视图或选择指标，调整组织、时间、分组、筛选、对比和排序，用「归因拆解」查看一个数字或变化由哪些分组构成。
- 在 `/units` 核对官方和个人指标的口径、计算方式和上下游。业务术语与数据源可分别在 `/terms` 和 `/sources` 查阅。
- 管理员在 `/admin` 管理成员与权限、数据权限包、数据与发布、业务术语，并查阅使用记录。

查询用 `clock` 和 `group_by` 指定观察时点与分组，指标的 `params` 只传入业务参数。分组转发和固有粒度见[指标架构](docs/metric_architecture.md)。

## 本地启动

需要 uv 和根目录 [package.json](package.json) 的 `packageManager` 指定的 Bun 版本。在仓库根目录运行以下命令。示例使用默认密码模式创建首位管理员。需要免密码登录时，先按[企业邮箱登录](docs/email_otp_design.md)配置邮件服务并采用其中的开户命令。

```sh
bun ci
uv run demo/generate_demo_data.py
bun run validate-package demo --data-dir data/demo_semantic_data
cp .env.example .env
```

在本地 `.env` 设置 `PA_AUTH_SECRET` 为 `openssl rand -hex 32` 生成的值，并保留该密钥供后续启动使用。以下命令适用于 Bash。邮箱验证码模式无需设置或输入管理员密码。

```bash
bun run seed:demo --packs-only
read -rs -p 'Admin password: ' PA_USER_PASSWORD && echo
export PA_USER_PASSWORD
bun run user:create admin@example.test Administrator admin --all-packs
unset PA_USER_PASSWORD
bun run seed:demo admin@example.test
```

开发模式启动 TanStack Start（热更新，默认监听 `http://127.0.0.1:8788`）：

```sh
bun run --filter @pa/web dev
```

构建并启动生产服务：

```sh
bun run build
bun web/serve.ts
```

打开 `http://127.0.0.1:8788`，使用 `Cmd/Ctrl+K` 搜索指标、视图、看板与术语。生成器默认发布最近五年的完整月份，设置 `PA_DEMO_AS_OF_MONTH=YYYY-MM` 可固定截止月。`bun run check` 包含格式、静态检查、类型检查、前端架构守卫、Bun 和 Python 测试、Web 构建和开源边界检查。完成构建后，确保本机有 OpenSSL（为临时 SMTP 服务生成本地证书），使用 `bun run test:e2e` 针对 `web/dist` 启动隔离的临时服务并运行真实浏览器验收。可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定 Chromium，或执行 `bun --bun playwright-core install chromium`。

## 工作区结构

| 工作区 / 模块 | 职责 |
| --- | --- |
| `packages/kernel` | 语义内核。`src/engine` 负责语义包加载与校验、逻辑图类型检查、DuckDB 执行、隐私保护与叙述，`src/protocol` 是经 `@pa/kernel/protocol` 导出的语义与结果卡线上合同，以及数值、时点与归因的统一读法 |
| `packages/result-view` | CrystalBox 结果卡的图形编译、渲染与设计令牌，通过 `CardHost` 接入控制台和 MCP App |
| `web/src` | TanStack Start SSR 控制台（探索、看板、指标字典、系统管理）、Server Functions、协议路由与单文件 MCP App 卡片。各功能在 `features/`，共用的领域模型与组件在 `shared/`，设计系统在 `ui/` |
| `server/src/kernel` | 发布、目录、指标、查询、视图、看板、审计与受控明细下钻等域服务，以及模型工具注册表、卡片动作与 MCP 会话 |
| `server/src/protocol` | 经 `@pa/server/console-protocol` 导出的控制台线上合同：账号、术语、审计、看板、已存视图、工作区与对话 |
| `server/src/agent` | 内置 AI 助手：使用内核模型工具与指令，另有一个向用户追问的交互工具。指令、工具与展示卡片的方式和 MCP 相同。轮次在后台运行，写操作形成待确认的提案 |
| `server/src/platform` | 各服务共用的底层约定：主体与组织授权、组织目录、数据权限包编译与覆盖校验、审计接口、包内路径约束与平台错误 |
| `server/src/core` | 账户与 OAuth、成员授权、API Key 与业务术语 |
| `server/src/interfaces` | `/mcp`、`/api/agent/`、`/api/exports/`、OAuth 与探针协议处理器。`POST /api/agent/turns` 发起轮次，`GET …/turns/:id/stream` 以 SSE 跟随并按事件编号续读，`POST …/turns/:id/cancel` 停止 |
| `server/src/storage` | SQLite 连接、事务单元与顺序迁移 |
| `server/src/cli` | 创建账户、签发密钥、校验语义包与写入 Demo 看板的命令 |

SQLite 持久化账户、授权、已存视图、看板与治理资产。`web` 由 TanStack Start 统一托管控制台页面、协议路由及单文件 MCP App 卡片。私有业务口径和真实数据通过外部语义包与快照挂载。

## 单容器部署

先生成 Demo Parquet 并配置本地 `.env`。Compose 挂载只读语义包、只读快照目录及可写服务状态，容器入口为 `bun web/serve.ts`。首次部署可在构建后初始化账户与看板，再启动服务：

```bash
docker compose build
docker compose run --rm server bun run validate-package /semantic-package --data-dir /semantic
docker compose run --rm server bun run seed:demo --packs-only
read -rs -p 'Admin password: ' PA_USER_PASSWORD && echo
export PA_USER_PASSWORD
docker compose run --rm -e PA_USER_PASSWORD server bun run user:create admin@example.test Administrator admin --all-packs
unset PA_USER_PASSWORD
docker compose run --rm server bun run seed:demo admin@example.test
docker compose up -d
docker compose ps
```

已有状态目录或使用 `PA_ALLOW_OPEN=1` 本机免登录演示时，可直接执行 `docker compose up --build` 构建并启动。

`/readyz` 检查 SQLite 连接，并确认语义内核能从 `current` 发布目录加载语义包。`PA_SERVER_PORT` 控制宿主机端口，`PA_BASE_URL` 设为用户访问的完整源地址。对外部署使用 HTTPS 反向代理。本机免登录演示可留空密钥并设置 `PA_ALLOW_OPEN=1`，此模式使用本地管理员身份。

## 连接 MCP

PA 默认提供 OAuth 动态客户端注册（DCR），并关闭客户端元数据文档（CIMD）。内网部署可保持 `PA_OAUTH_CIMD=0`，支持 DCR 的客户端可直接向 PA 注册，无需 PA 访问客户端的公网元数据地址。需要使用 URL 作为客户端 ID 且 PA 能直接访问对应的 HTTPS 文档时，设置 `PA_OAUTH_CIMD=1`，DCR 仍可用。更改配置后重启服务，使用 Docker Compose 时运行 `docker compose up -d` 以应用新配置。已缓存旧配置的客户端可能需要断开后重新授权。

在支持 Streamable HTTP 的客户端添加 `<PA_BASE_URL>/mcp`。选择 OAuth 2.0 时，客户端通过资源元数据发现授权服务器，完成浏览器登录并授权 `mcp` 作用域。使用 API Key 时，在账户菜单创建密钥，将其放入客户端的 `Authorization: Bearer <key>` 请求头，密钥对话框提供 Cursor、Claude Desktop 与 Codex 的配置片段。支持 MCP Apps 的客户端可打开 CrystalBox 结果卡。询问人员名单时，MCP 查询随汇总结果提供 PA Studio 查看链接，普通文本客户端也能使用，无需卡片再次调用工具。支持打开链接的宿主还可从卡片直达该读数。工作台按当前登录者的权限显示明细。PA Studio 自带的 AI 助手可以在对话中直接展开获授权的名单。两种入口都不会将实名行交给模型。

模型工具由 [tools.ts](server/src/kernel/tools.ts) 注册。`catalog` 发现能力，`lookup` 核对组织与筛选值，`query` 执行分析，通过统一的 `metrics[]` 数组支持已登记指标、`inline` 完整 DAG 与 `aggregate` 单源简写并排混查，`explain` 按维度拆解卡片的总量或对比差值，`define_metric` 登记或修订个人指标（支持 `steps`、`aggregate` 及通过 `from_run` / `from_view` 从已有卡片或视图显式提取局部指标），`save_view` 独立保存或归档视图（随视图保留局部指标，不自动登记个人指标），`create_export` 为能执行本地脚本的客户端签发一次性 CSV 下载链接。配置看板服务后提供 `board`，只有管理员可用 `certify_metric`。已打开的 MCP App 另凭卡片令牌调用 `rerun_card`、`metric_recipe`、`compare_baseline`、`explain_card`、`list_dimension_values` 和 `export_csv`。语义接口不开放 SQL。

只读重开 `query({ from: run_id })` 或仅换图时，保留原结果和对照。保存视图或加入看板时，局部指标与业务对照（同比、环比、时间平移、固定时点、筛选或组织切片）一起保存。指定独立 `metrics` 的对照切片、`baseline`、`latest` 和另一张卡片的 `run_id` 属于诊断对比，不写入视图。编辑运行或调用 `rerun_card` 时，省略 `compare_to` 会继承业务对照、适用的 `baseline` 或指标切片，传 `null` 则清除对照。

## 语义包

`demo/` 是公开的语义包示例：`catalog.yml` 声明数据源、列与组织口径，`policy.yml` 声明 PII、k 匿名与安全切片等治理策略，`units/` 下维护官方指标与断言，`views/` 组合指标为官方视图，`fixtures/` 用内存微样本校验边界与权限（其中查看者的组织授权写作 `org_clauses`，各层求交），可选的 `seed.json` 声明预设数据权限包、业务术语与示例看板并随 `validate-package` 整包校验。私有适配仓库按同一结构维护语义包，校验后将 `PA_SEMANTIC_PACKAGE_DIR` 指向该包，`PA_SEMANTIC_DATA_DIR` 指向含 `current` 的发布目录：

```sh
bun run validate-package <package-dir> --data-dir <publication-dir>
```

内置 AI 助手为可选项。设置 `PA_AGENT_BASE_URL`、`PA_AGENT_API_KEY` 与 `PA_AGENT_MODEL` 指向任一 OpenAI 兼容的 Chat Completions 接口后，侧栏与命令面板显示 AI 助手。模型的上下文窗口不是 128,000 token 时，用 `PA_AGENT_CONTEXT_WINDOW` 写明。留空时仍能直接查询。

## 深入阅读

[指标与视图](docs/metric_architecture.md) · [观察时钟](docs/time_contract.md) · [结果呈现](docs/presentation_contract.md) · [存储与恢复](docs/storage_model.md) · [交互约定](docs/ui_spec.md)
