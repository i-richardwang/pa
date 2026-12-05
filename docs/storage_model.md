# 应用存储

SQLite 使用 WAL 与外键约束。迁移器在取得写锁后核对已应用的编号与文件名，按序执行待处理的 SQL 并登记版本。迁移失败时整批回滚。

报告与看板默认私有。修改操作应以主键和预期 revision 作为更新条件，并在同一事务中递增 revision。报告历史保留每次保存的定义。查询记录与审计只持久化定义、授权审计标识和运行元数据。

表结构见 [0001_initial.sql](../server/src/storage/migrations/0001_initial.sql)。

## 数据发布清单

发布者在不可变版本目录写完 Parquet 和 `manifest.json` 后原子替换 `current` 链接。每个不同的数据版本须有唯一指纹。v2 清单使用 `schema_version: 2`（省略时按 v2 解析）、`version`、`content_fingerprint` 和按文件名索引的 `files`。可选的 `semantic_package` 指向包 ID，`as_of_month` 使用 YYYY-MM。文件元数据可声明十六进制 SHA-256 和行数。验证器检查路径、摘要、必需列和物理类型；行数供发布者描述数据规模。

构建清单格式（`build_id` 与 `artifacts`）同样兼容：每个 artifact 通过 `file` 标识文件，也可声明摘要和行数，可选 `schema_version` 与 `as_of_month`。服务以 `build_id` 标识快照，缺少截止月时从主日历锚点的最大月份推导。

## 协调备份与恢复

先停止所有写入同一状态目录的服务、账号命令和后台任务，等待数据库连接关闭。在同一停写窗口内分别用 SQLite 的 `.backup` 导出 `app.db` 与 `auth.db`，然后恢复写入。该接口包含已提交到 WAL 的页。对两个备份分别执行 `PRAGMA integrity_check`，作为同一备份集保存，记录所用服务版本并安全保管对应认证密钥。

恢复时保持所有写入方停机，将同一备份集恢复到全新的状态目录，使用原认证密钥和兼容的服务版本启动。检查就绪端点及登录，再切换流量。
