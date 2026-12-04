# PA 仓库约定

PA 是人员分析语义服务。公开仓库只维护通用产品核心与 `demo/` 虚构语义包；企业源表名、字段映射、排除口径、真实组织、职级映射、术语、评测与部署配置只能放在外部私有适配仓库。

## 架构边界

- Cube Core 单容器 + DuckDB 直读 parquet；不使用 Cube Store、预聚合或原始事实 join。
- 单张宽事实表只存自身数据；跨事实指标按语义包正式指标依赖图拆成单表子查询，汇总后再对齐重算。
- MCP adapter 只做协议映射，不开放 SQL，不接受临时指标定义，不承担业务编排。
- `server/src/engine/metric_model.ts` 只实现合同与装配算法；具体指标图来自 `PA_SEMANTIC_PACKAGE_DIR` 指向的纯声明语义包（入口 `semantic_package.yml`，不得执行代码或逃逸包目录）。Cube 与服务必须读取同一包目录，应用核心不得导入私有包。
- `$PA_SEMANTIC_DATA_DIR/current` 的 parquet 只读挂载；生成器按版本写入后原子切换 `current`。
- 行级与成员级权限由 Cube `access_policy` 控制；正式指标只在全部组成指标对当前用户可见时公开。
- 目录加载严格 fail-closed：公开成员缺 `title`/`description`/`time_contract`/`metric_domain_id`/`dimension_group`、时钟锚点缺失或重复、循环依赖或同名维度定义冲突时直接拒绝加载。

## 开发与校验

- 服务与前端用 TypeScript（Bun 管理依赖和开发脚本，生产运行时以 Node 为基线）；Python 脚本使用 PEP 723 inline 依赖并通过 `uv run` 执行，不在仓库内建 venv。
- 命名约定：语义模型成员、数据字段与领域源码路径用 ASCII `snake_case`，React 组件用 `PascalCase`，UI 文案和文档正文可用中文。
- 前端规则：色值只在 `server/src/presentation_core/tokens.css` 与 `design_tokens.ts` 定义；跨页界面原则见 `docs/ui_spec.md`。`useEffect` 依赖数组只放原始值或稳定引用，每次渲染新建的值放进 ref。前端单测不执行 effect 和事件处理，改动交互逻辑后必须在真实浏览器验证。

常用入口：

```sh
uv run demo/generate_demo_data.py
docker compose up -d --build
cd server && bun run check
```

分步校验、实链回归（`smoke`、`smoke:oauth`、`eval:*`）及账号脚本（`user:create`、`key:issue`）清单见 `server/package.json`。改动 Demo 或语义包合同时，需确保包加载、模型暴露、能力地图测试与 `check:open-source` 全部通过。

## 纪律

- 不修改或复制用户的本地数据；不提交 `.env`、密钥、数据库、parquet、真实查询结果或未经审核的截图。
- 私有适配发现核心缺能力时，先将通用扩展点合入公共核心，再在私有包消费；不得长期分叉核心实现。
- 注释、文档与变更后清理按 [代码与仓库内容质量标准](docs/code_quality_standard.md) 执行。
