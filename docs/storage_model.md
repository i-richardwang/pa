# 应用存储

SQLite 使用 WAL 与外键约束。迁移器在取得写锁后核对已应用的编号与文件名，按序执行待处理的 SQL 并登记版本。迁移失败时整批回滚。

报告与看板默认私有。修改操作应以主键和预期 revision 作为更新条件，并在同一事务中递增 revision。报告历史保留最近 20 个版本的定义。查询记录与审计只持久化定义、授权审计标识和运行元数据。

应用库和认证库各自记录迁移版本，共用上述加锁迁移器。初始结构分别见 [应用库迁移](../server/src/storage/migrations/0001_initial.sql) 与 [Better Auth 迁移](../server/src/storage/auth_migrations/0001_better_auth_initial.sql)。

## 数据发布清单

发布者在不可变版本目录写完 Parquet 和 `manifest.json` 后原子替换 `current` 链接。每个数据版本使用唯一指纹。两种清单均可声明 `semantic_package`、截至月 `as_of_month`（YYYY-MM）、文件 SHA-256 与行数。

| 清单 | 快照身份 | 文件索引 | 可选的 `schema_version` |
| --- | --- | --- | --- |
| 文件清单 | `version` 与 `content_fingerprint` | `files` 以文件名为键 | 2 |
| ETL 构建清单 | `build_id` 同时作为版本与指纹 | `artifacts` 中每项的 `file` 指定文件名 | 正整数 |

服务校验路径、声明的摘要、必需列及物理类型。行数供发布者描述数据规模。缺少截至月时，服务从主日历锚点推导最大月份。

## 协调备份与恢复

先停止所有写入同一状态目录的服务、账号命令和后台任务，等待数据库连接关闭。在同一停写窗口内分别用 SQLite 的 `.backup` 导出 `app.db` 与 `auth.db`，然后恢复写入。该接口包含已提交到 WAL 的页。对两个备份分别执行 `PRAGMA integrity_check`，作为同一备份集保存，记录所用服务版本并安全保管对应认证密钥。

恢复时保持所有写入方停机，将同一备份集恢复到全新的状态目录，使用原认证密钥和兼容的服务版本启动。检查就绪端点及登录，再切换流量。
