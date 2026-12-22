# 应用存储与数据发布

## 服务状态

认证状态和应用状态分别保存在 `auth.db` 与 `app.db`。应用 SQLite 的演进以 [顺序迁移](../server/src/storage/migrations) 为准。

| 存储 | 职责 |
| --- | --- |
| `user_authorization`、`business_term` | 账号角色、组织、敏感域、实名下钻授权与业务术语 |
| `kernel_unit` | 指标定义与版本。个人指标归档写入 `archived_at`，保留历史引用 |
| `kernel_run` | 不可变的运行值：运行上下文、聚合结果与治理证据。同一用户的同一内容键只存一行，重复运行直接复用 |
| `kernel_run_comparison` | 两次运行之间的不可变对比记录，其 ID 与运行 ID 同属卡片句柄 |
| `kernel_artifact` | 已存视图、所有者、可见性、视图定义与三项版本策略 |
| `kernel_board`、`kernel_board_tile` | 看板、修订号及视图或 Markdown 瓦片布局 |
| `kernel_agent_session`、`kernel_agent_turn`、`kernel_agent_turn_run` | 会话范围、轮次、工具摘要，以及轮次对运行和对比记录的引用 |
| `kernel_audit_log` | 语义操作、合规查阅、账号与密钥变更及审计导出的审计，被拒绝的请求同样入账。一次用户或模型操作只记一行，并标注来源通道与所改动的对象 |

视图引用和布局按所有者校验。看板按修订号检查并发写入。不可用瓦片只向客户端提供占位及布局，服务端根据同一看板的瓦片 ID 保留引用。另存定稿副本和涉及共享引用的升级采用写时复制。

运行按有效期回收，被对话轮次引用的运行及其对比记录保留到会话删除为止。

实名投影按页即时生成，禁止写入运行快照、对话卡片、审计明细或缓存。CSV 交付使用 UTF-8、CRLF、字段引号转义和公式前缀防护。导出审计记录不包含实名投影内容。

## 发布清单

在新版本目录写入 Parquet 与 `manifest.json`，校验完成后原子切换 `current`。Manifest v3 记录 `schema_version`、`vintage`、`published_at`、各源 `watermarks` 与按文件名索引的 `files`。文件条目包含 `rows`、`available_through` 和 `sha256`，目录引用的每个 Parquet 都须有有效摘要，缺失或不符时拒绝加载。一次读取绑定解析得到的不可变目录。保留固定版本视图所需的历史快照，恢复时同步核对语义包和发布目录。

## 协调备份与恢复

先停止所有写入同一状态目录的服务、账号命令和后台任务，等待数据库连接关闭。在同一停写窗口内分别用 SQLite 的 `.backup` 导出 `app.db` 与 `auth.db`，然后恢复写入。该接口包含已提交到 WAL 的页。对两个备份分别执行 `PRAGMA integrity_check`，作为同一备份集保存，记录所用服务版本并安全保管对应认证密钥。

恢复时保持所有写入方停机，将同一备份集恢复到全新的状态目录，使用原认证密钥和兼容的服务版本启动。检查就绪端点及登录，再切换流量。
