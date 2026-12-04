# 应用存储

SQLite 使用 WAL 与外键约束。迁移器在取得写锁后核对已应用的编号与文件名，按序执行待处理的 SQL 并登记版本。迁移失败时整批回滚。

报告与看板默认私有。修改操作应以主键和预期 revision 作为更新条件，并在同一事务中递增 revision。报告历史保留每次保存的定义。查询记录与审计只持久化定义、授权审计标识和运行元数据。

表结构见 [0001_initial.sql](../server/src/storage/migrations/0001_initial.sql)。
