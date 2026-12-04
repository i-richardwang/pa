# PA — People Analytics Service

PA 是面向组织与人才数据的语义分析服务。它将人员规模、流动、编制和调研等指标组织为受控语义目录，让 Agent、Web 控制台与 MCP 客户端通过“指标 × 维度 × 时间 × 过滤”查数，而不直接生成 SQL。

仓库默认运行完全虚构、确定性生成的 Demo 数据，不依赖任何企业内部数据或系统。

## 核心设计

- **独立宽事实表**：Cube Core + DuckDB 直读 parquet，不做跨事实表原始行 join。
- **正式指标依赖图**：跨事实比率由 TypeScript Planner 拆成单表子查询，汇总后再按标准维度键对齐重算。
- **受控查询协议**：MCP adapter 只做协议映射，不开放 SQL，也不接受临时指标定义。
- **权限裁剪目录**：正式指标只有在全部基础指标对当前用户可见时才暴露。
- **一套核心，多套语义包**：公开 Demo 与外部私有部署共用同一套声明格式，通过环境变量切换。
- **共享交付层**：控制台与 MCP 共用报告、看板、图表渲染、CSV 导出与受控明细查看。

```mermaid
flowchart LR
  P["版本化语义包<br/>分类 + 正式指标 + Cube 模型"] --> C["Cube Core<br/>单事实聚合与权限"]
  P --> S["PA 应用服务"]
  D["只读语义 parquet"] --> C
  C --> S
  S --> M["MCP / Agent"]
  S --> W["Web 控制台"]
  S --> E["报告 / 看板 / 导出"]
```

## 快速开始

环境要求：Docker、Bun、`uv`、Node.js。

1. 准备本地配置：

   ```sh
   cp .env.example .env
   ```

   将 `CUBEJS_API_SECRET` 改为随机值。仅本机临时体验时可设 `PA_ALLOW_OPEN=1`；服务默认只监听 `127.0.0.1`。

2. 生成确定性虚构数据：

   ```sh
   uv run demo/generate_demo_data.py
   ```

   默认截至部署前最后一个完整月份，生成五年人员数据与多期 Q12 虚构调研数据；如需固定回归截止月，可加 `PA_DEMO_AS_OF_MONTH=YYYY-MM`。

3. 启动服务：

   ```sh
   docker compose up -d --build
   curl http://127.0.0.1:4000/readyz
   curl http://127.0.0.1:8788/healthz
   ```

4. 可选：为 Demo 账号播种示例报告、看板与业务术语：

   ```sh
   cd server && bun run seed:demo -- demo@pa.local
   ```

Web 控制台：`http://127.0.0.1:8788/dashboard`；MCP Streamable HTTP：`http://127.0.0.1:8788/mcp`。

开启鉴权后，交互式 MCP 客户端通过该入口自动发现 OAuth 授权服务，无头客户端使用账号签发的 API Key。两种方式均按账号当前数据权限执行，账号封禁或删除后返回 401。认证端点按直连对端 IP 限流（反向代理后的请求共用代理 IP 额度）。

### Codex Plugin

[`plugins/pa`](./plugins/pa) 是内置完整插件制品（入口 [`plugins/pa/.codex-plugin/plugin.json`](./plugins/pa/.codex-plugin/plugin.json)，本地 marketplace 见 [`.agents/plugins/marketplace.json`](./.agents/plugins/marketplace.json)），默认指向 `http://127.0.0.1:8788/mcp`。连接其他部署时，在客户端工作区 MCP 配置中修改服务 `pa` 的地址即可，查询技能共用同一份。

### 本机并行运行多套语义包

Compose 不固定容器名，靠 `COMPOSE_PROJECT_NAME` 隔离实例。每个实例需配置独立的 `PA_CUBE_PORT`、`PA_SERVER_PORT`、`PA_SEMANTIC_DATA_DIR` 和 `PA_SERVER_DATA_DIR`，并确保 Cube 与服务指向同一个 `PA_SEMANTIC_PACKAGE_DIR`。

公开 Demo 的独立配置模板见 [`deploy/local/public.env.example`](./deploy/local/public.env.example)：

```sh
cp deploy/local/public.env.example .env.public.local
# 修改 .env.public.local 中的 CUBEJS_API_SECRET
PA_SEMANTIC_DATA_DIR=./data/public_semantic_data uv run demo/generate_demo_data.py
docker compose --env-file .env.public.local up -d --build
```

## 语义包边界

每个部署只加载一个纯声明语义包目录（公开版默认 [`demo/`](./demo)）：

```text
your_semantic_package/
├── semantic_package.yml   # schema 版本、授权范围、时间源、业务分类、正式指标图
└── model/
    ├── cubes/             # 独立宽事实叶子模型
    └── views/             # 指标执行视图与受控记录视图
```

`semantic_package.yml` 不能执行代码，加载器会拒绝未知结构、重复 ID、非法时间源关系、未登记指标域、缺失目录以及越界路径。账号授权范围以通用 `{ id, values }` 写入 JWT 并绑定语义包稳定 ID；核心不感知其具体业务含义，实际行级过滤只在语义包的 Cube `access_policy` 中声明。

## 数据合同

Cube 只读取 `$PA_SEMANTIC_DATA_DIR/current/*.parquet`。Demo 生成器校验时间覆盖、人员守恒、调研回复与评分边界后，写入带内容指纹的不可变版本目录并原子切换 `current`。本地数据、数据库、密钥与 `.env` 均不入库。

Demo 调研指标默认要求至少 5 份有效样本，题项使用 `Q01`–`Q12` 编码、公开四层结构与概括短标题。Q12® 是 Gallup, Inc. 的商标，正式题项属于其专有内容；本项目与 Gallup 无隶属或认可关系，仅生成用于产品演示的虚构评分（参见 [Gallup Q12 介绍](https://www.gallup.com/workplace/285674/employee-engagement.aspx)）。

## 开发与目录

```sh
cd server
bun install
bun run check
```

完整脚本见 [`server/package.json`](./server/package.json)，贡献说明见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。

| 路径 | 用途 |
| --- | --- |
| `demo/` | 公开虚构语义包、Cube 模型与确定性数据生成器 |
| `plugins/pa/` | Codex 插件与 `pa-analytics` 查询技能 |
| `server/src/semantic_core/` | 纯语义合同、时间合同与查询编译类型 |
| `server/src/contracts/` | 前后端与 MCP 共用的公共数据结构 |
| `server/src/presentation_core/` | 图表配置、形态判定与设计令牌 |
| `server/src/engine/` | 语义包加载、正式指标规划、执行与结果变换 |
| `server/src/application/` | 控制台与 MCP 共用的应用服务 |
| `server/src/ports/` & `adapters/` | 外部端口接口及 Cube / 鉴权 / 日志实现 |
| `server/src/storage/` | SQLite 持久化与导出票据 |
| `server/src/composition/` | 服务端依赖装配 |
| `server/src/mcp/` & `dashboard/` | MCP 协议映射与控制台 HTTP 接口 |
| `server/result_view/` & `widget/` | 共用结果渲染包与 MCP App Widget |
| `server/console/` | Web 控制台（认证、目录、分析、报告、看板） |
| `docs/` | 指标、时间、呈现、存储、UI 与质量规格 |

## 安全与许可

安全漏洞请按 [`SECURITY.md`](./SECURITY.md) 私下报告。本项目以 [Apache License 2.0](./LICENSE) 开源，第三方改编代码许可见 [`docs/third_party_licenses.md`](./docs/third_party_licenses.md)。
