import { randomUUID } from "node:crypto";
import {
  EntityIdSchema,
  FeedbackListQuerySchema,
  FeedbackResolveInputSchema,
  FeedbackSubmitInputSchema,
  type FeedbackGroup,
  type FeedbackPage,
} from "@pa/kernel/protocol";
import type { z } from "zod";
import { NotFoundError, ValidationError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { getUserProfiles } from "./auth.ts";
import { adminOnly } from "./contracts.ts";
import { normalize } from "./terms_service.ts";

export function createFeedbackService(db: SqliteDatabase, authDb?: SqliteDatabase) {
  return {
    submit(p: Principal, input: z.input<typeof FeedbackSubmitInputSchema>) {
      const { ask, detail } = FeedbackSubmitInputSchema.parse(input);
      const topic_key = normalize(ask);
      if (!EntityIdSchema.safeParse(topic_key).success)
        throw new ValidationError("反馈主题必须为 1 至 300 个字符。");
      const id = randomUUID();
      db.prepare("INSERT INTO feedback(id,user_id,topic_key,ask,detail) VALUES(?,?,?,?,?)").run(
        id,
        p.userId,
        topic_key,
        ask,
        detail,
      );
      return { id, topic_key, status: "open" as const };
    },
    listGrouped(p: Principal, input: unknown = {}): FeedbackPage {
      adminOnly(p);
      const { status, limit, offset, sort, order } = FeedbackListQuerySchema.parse(input ?? {});
      const filter = "FROM feedback WHERE (? IS NULL OR status=?) GROUP BY topic_key,status";
      const args = [status ?? null, status ?? null];
      const { total } = db
        .prepare(`SELECT count(*) AS total FROM (SELECT 1 ${filter})`)
        .get(...args) as { total: number };
      const rows = db
        .prepare(`
        WITH groups AS (
          SELECT topic_key,min(ask) AS topic_title,status,count(*) AS count,max(created_at) AS last_seen,
            max(note) AS note,json_group_array(DISTINCT user_id) AS caller_ids
          ${filter} ORDER BY ${sort} ${order},topic_key,status LIMIT ? OFFSET ?
        )
        SELECT g.*,(
          SELECT json_group_array(json_object('id',id,'ask',ask,'detail',detail))
          FROM (
            SELECT id,ask,detail FROM feedback WHERE topic_key=g.topic_key AND status=g.status
            ORDER BY created_at DESC,rowid DESC LIMIT 20
          )
        ) AS entries FROM groups g ORDER BY ${sort} ${order},topic_key,status`)
        .all(...args, limit, offset) as (Omit<FeedbackGroup, "entries" | "callers"> & {
        entries: string;
        caller_ids: string;
      })[];
      const groups = rows.map(({ entries, caller_ids, ...r }) => ({
        ...r,
        entries: JSON.parse(entries) as FeedbackGroup["entries"],
        callerIds: JSON.parse(caller_ids) as string[],
      }));
      const users = getUserProfiles(
        authDb,
        groups.flatMap((g) => g.callerIds),
      );
      return {
        groups: groups.map(({ callerIds, ...g }) => ({
          ...g,
          callers: callerIds.toSorted().flatMap((id) => {
            const user = users.get(id);
            return user ? [user] : [];
          }),
        })),
        total,
        limit,
        offset,
      };
    },
    resolve(p: Principal, key: string, input: unknown) {
      adminOnly(p);
      const { status, note } = FeedbackResolveInputSchema.parse(input);
      const rows = db
        .prepare(
          "UPDATE feedback SET status=?,note=?,resolved_by=?,resolved_at=CURRENT_TIMESTAMP WHERE topic_key=? AND status='open' RETURNING id",
        )
        .all(status, note, p.userId, normalize(key));
      if (!rows.length) throw new NotFoundError("未找到待处理的反馈主题，请刷新列表后重试");
      return { status, count: rows.length };
    },
  };
}
