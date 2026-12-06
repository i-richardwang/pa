# 应用存储

SQLite 使用 WAL 与外键约束。迁移器在取得写锁后核对已应用的编号与文件名，按序执行待处理的 SQL 并登记版本。迁移失败时整批回滚。

应用库和认证库各自记录迁移版本，共用加锁迁移器。见 [应用库定义](../server/src/storage/migrations/) 与 [认证库定义](../server/src/storage/auth_migrations/)。

## 查询运行、报告与诊断

- `query_run` 保存查询定义、呈现与运行元数据。按 `source` 保留运行记录，`explore` 与 `mcp` 为 90 天，`report` 与 `board` 为 7 天。探索历史默认列出前两类。按运行 ID 取结果卡、下钻或下载 CSV 时，服务端按当前查看者权限重放定义，并要求运行指纹与当前快照一致。版本冲突时要求重新执行查询。
- 报告与看板默认私有。私有报告仅所有者可读写，管理员也受此约束。写入校验预期修订号，并在同一事务内递增。报告历史保留最近 20 个定义版本。
- 保存共享看板、添加卡片或恢复共享看板需要发布私有报告时，操作者须拥有待发布报告，并用 `publish_private_reports` 提交与待发布列表精确匹配的 `(id, if_revision)`。看板与这些报告在同一事务内更新，每份报告只递增一次修订号。
- `usage_log` 保留 90 天的结构化调用诊断。主体标题由目录解析为公开标题，错误摘要使用按代码预设的静态文案，`catalog_diagnostics` 汇总搜索与未命中计数。诊断与审计不保存调用方自由文本或结果行。定性目录缺口统一通过 `submit_gap_feedback` 收集。

## CSV 交付

CSV 以标准聚合长表交付，每行对应一个期间与分组坐标或总计，列保留查询定义中的维度和结果列。交叉表生成的差值列仅用于呈现。`export_csv` 签发绑定查看者且有效期为 15 分钟的票据。MCP `resources/read` 读取 `pa://export/{ticket}`，资源体积上限为 10 MiB。超限时用同一票据的 `download_url` 访问 HTTP `/export/:ticket` 流式下载。

## 数据发布清单

发布者在不可变版本目录写完 Parquet 和 `manifest.json` 后原子替换 `current` 链接。`manifest.json` 声明 `schema_version: 2`、`version`、唯一指纹 `content_fingerprint` 与以文件名为键的 `files` 索引，并可选声明 `semantic_package`、截至月 `as_of_month`（`YYYY-MM`）、文件 SHA-256 与行数。

`files[name].available_through`（`YYYY-MM`）声明文件的发布水位，含该月。水位内无记录的事件月视为已发布，水位外的记录不纳入期间查询。省略此字段时，水位取文件中最大 `period_month` 所在月，空文件无可推导的水位。

省略 `as_of_month` 时，快照截至月取主日历锚点的发布水位。服务校验路径、声明的摘要、必需列及物理类型。行数供发布者描述数据规模。[服务端校验](../server/src/engine/publication.ts)

## 协调备份与恢复

先停止所有写入同一状态目录的服务、账号命令和后台任务，等待数据库连接关闭。在同一停写窗口内分别用 SQLite 的 `.backup` 导出 `app.db` 与 `auth.db`，然后恢复写入。该接口包含已提交到 WAL 的页。对两个备份分别执行 `PRAGMA integrity_check`，作为同一备份集保存，记录所用服务版本并安全保管对应认证密钥。

恢复时保持所有写入方停机，将同一备份集恢复到全新的状态目录，使用原认证密钥和兼容的服务版本启动。检查就绪端点及登录，再切换流量。
