# PA · People Analytics Service

PA 将人员分析问题表达为统一的 `SemanticQuery`，通过同一套授权与指标合同为 Web 控制台和 MCP 客户端提供结果。控制台支持探索、版本化报告、看板和数据字典。管理员可维护成员权限、业务术语和缺口反馈，并查看数据能力地图与调用统计。仓库附带的 Demo 使用确定性生成的虚构数据。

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

打开 `http://127.0.0.1:8788`。共享看板会随查看者权限重新计算。生成器默认发布最近五年的完整月份，设置 `PA_DEMO_AS_OF_MONTH=YYYY-MM` 可固定截止月。`bun run check` 包含格式、静态检查、类型检查、前端架构守卫、Bun / Node / Python 测试、全部构建和开源边界检查。完成构建后，使用 `bun run test:e2e` 启动隔离的临时服务并运行真实浏览器验收。可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定 Chromium，或执行 `bunx playwright-core install chromium`。

## 工作区结构

| 工作区 / 模块 | 职责 |
| --- | --- |
| `web/src` | TanStack Start SSR 控制台、History API 路由、Server Functions、协议路由与两个单文件 MCP App 卡片 |
| `server/src/interfaces` | MCP Streamable HTTP、OAuth、导出下载与探针协议处理器 |
| `server/src/capabilities` | 原子能力的输入输出校验与 MCP 调用记录 |
| `server/src/core` | 权限、查询生命周期、报告版本、看板与治理 |
| `server/src/engine` | 语义包校验、不可变快照、行级裁剪、DuckDB 聚合与受控明细 |

SQLite 持久化账户、授权与治理资产。`packages/semantic` 提供浏览器与服务共享的语义合同，`packages/result-view` 提供结果编译渲染及设计令牌，`web` 由 TanStack Start 统一托管控制台页面、协议路由及单文件 MCP App 卡片，生产由 `node web/serve.js` 启动。私有业务口径和真实数据通过外部语义包与快照挂载。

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

`/readyz` 检查 SQLite 连接和当前已加载快照的清单可读性，返回版本与最近一次刷新状态。探测不占用 DuckDB 查询槽位。`PA_SERVER_PORT` 控制宿主机端口，`PA_BASE_URL` 设为用户访问的完整源地址。对外部署使用 HTTPS 反向代理。本机免登录演示可留空密钥并设置 `PA_ALLOW_OPEN=1`，此模式使用本地管理员身份。

## 连接 MCP

在支持 Streamable HTTP 的客户端添加 `<PA_BASE_URL>/mcp`。选择 OAuth 2.0 时，客户端通过资源元数据发现授权服务器，完成浏览器登录并授权 `mcp` 作用域。使用 API Key 时，在控制台左下角账户菜单创建密钥，将其放入客户端的 `Authorization: Bearer <key>` 请求头。支持 MCP Apps 的客户端可打开结果卡与单元格记录卡。分析工作流见 [PA 插件](plugins/pa/skills/pa-analytics/SKILL.md)。

## 将 v1 语义包迁移到 v2

```sh
bun run migrate-package --from server/test_fixtures/v1_demo_package --to data/migrated_demo
bun run validate-package data/migrated_demo --data-dir data/demo_semantic_data
```

将示例路径换成私有适配仓库的源包、空目标目录和对应快照。检查 `migration_report.txt`，按清单复核数据源、聚合、依赖及权限。需要人工决定的转换会返回非零状态。补齐声明并通过真实快照校验后，将 `PA_SEMANTIC_PACKAGE_DIR` 指向已验证的包，`PA_SEMANTIC_DATA_DIR` 指向含 `current` 的发布目录。
