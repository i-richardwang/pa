# PA · People Analytics Service

PA 用声明式语义包定义人员指标、分组维度、时间口径与组织权限。仓库中的 Demo 全部使用确定性生成的虚构数据。

## 运行 M0

开发环境需要 Bun、Node 24 和 uv。在仓库根目录执行：

```sh
bun ci
uv run demo/generate_demo_data.py
bun run validate-package demo --data-dir data/demo_semantic_data
bun run check
```

生成器默认覆盖最近五年的完整月份。设置 `PA_DEMO_AS_OF_MONTH=YYYY-MM` 可以固定截止月。每次发布写入独立版本，再原子切换 `current`。

## 工作区

| 目录 | 职责 |
| --- | --- |
| `packages/semantic` | 浏览器与服务共用的语义包、查询、时间和图表合同 |
| `packages/result-view` | 共享设计令牌 |
| `server` | YAML 加载器、DuckDB Parquet 校验、SQLite 迁移和 CLI |
| `web` | React 控制台构建入口 |

`docker compose up --build` 启动单服务骨架，健康检查位于 `/health`。当前里程碑交付语义包和存储基础，查询执行、鉴权及控制台工作台属于后续里程碑。

## 迁移语义包

```sh
bun run migrate-package --from server/test_fixtures/v1_demo_package --to data/migrated_demo
bun run validate-package data/migrated_demo --data-dir data/demo_semantic_data
```

目标目录须为空或尚未创建。迁移器验证转换结果后一次发布。请检查目标目录的 `migration_report.txt`。无法等价转换的聚合及依赖它的指标列入人工复核清单，命令返回非零。需要人工确认数据源或权限边界时，仅生成复核报告。
