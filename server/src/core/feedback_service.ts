import { randomUUID } from "node:crypto";
import { z } from "zod";
import { feedbackSubmitInputDto as feedbackInput } from "@pa/semantic";
import { adminOnly, page } from "./contracts.ts";
import { NotFoundError } from "../engine/errors.ts";
import { normalize } from "./terms_service.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Principal } from "../engine/access_control.ts";

export function createFeedbackService(db: SqliteDatabase) {
  return {
    submit(p: Principal, input: z.input<typeof feedbackInput>) {
      const { ask, detail } = feedbackInput.parse(input),
        id = randomUUID(),
        topic_key = normalize(ask);
      db.prepare("INSERT INTO feedback(id,user_id,topic_key,ask,detail) VALUES(?,?,?,?,?)").run(
        id,
        p.userId,
        topic_key,
        ask,
        detail,
      );
      return { id, topic_key, status: "open" as const };
    },
    listGrouped(p: Principal, input: unknown = {}) {
      adminOnly(p);
      const { status, limit, offset } = page
        .extend({ status: z.enum(["open", "accepted", "rejected"]).optional() })
        .parse(input);
      return db
        .prepare(
          "SELECT topic_key,min(ask) AS topic_title,status,COUNT(*) AS count,max(created_at) AS last_seen, max(note) AS note, json_group_array(json_object('id',id,'ask',ask,'detail',detail)) AS entries FROM feedback WHERE (? IS NULL OR status=?) GROUP BY topic_key,status ORDER BY last_seen DESC,topic_key LIMIT ? OFFSET ?",
        )
        .all(status ?? null, status ?? null, limit, offset)
        .map((row) => {
          const { entries, ...r } = row as {
            entries: string;
            topic_key: string;
            topic_title: string;
            count: number;
            last_seen: string;
            note: string | null;
            status: string;
          };
          return {
            ...r,
            entries: JSON.parse(entries) as { id: string; ask: string; detail: string }[],
          };
        });
    },
    resolve(p: Principal, key: string, input: unknown) {
      adminOnly(p);
      const { status, note } = z
        .strictObject({ status: z.enum(["accepted", "rejected"]), note: z.string().max(8000) })
        .parse(input);
      const rows = db
        .prepare(
          "UPDATE feedback SET status=?,note=?,resolved_by=?,resolved_at=CURRENT_TIMESTAMP WHERE topic_key=? AND status='open' RETURNING id",
        )
        .all(status, note, p.userId, normalize(key));
      if (!rows.length) throw new NotFoundError("Feedback unavailable");
      return { status, count: rows.length };
    },
  };
}
