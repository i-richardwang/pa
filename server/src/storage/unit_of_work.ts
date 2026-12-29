import { type SqliteDatabase, type SyncWrite, transaction } from "./sqlite.ts";

/**
 * Commits related writes together. What was cached from rows a failed write had already changed is
 * dropped with them, so every write that may touch such rows goes through one unit of work.
 */
export class UnitOfWork {
  private readonly db: SqliteDatabase;
  private readonly rollbacks: (() => void)[] = [];
  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  onRollback(invalidate: () => void): void {
    this.rollbacks.push(invalidate);
  }

  atomic<F extends () => unknown, T = ReturnType<F>>(write: SyncWrite<F, T>): T {
    try {
      return transaction<F, T>(this.db, write);
    } catch (error) {
      for (const invalidate of this.rollbacks) invalidate();
      throw error;
    }
  }
}
