import { randomUUID } from "node:crypto";
import {
  EntityIdSchema,
  TermCreateInputSchema,
  TermInputSchema,
  TermUpdateInputSchema,
  type BusinessTerm,
  type TermInput,
} from "@pa/kernel/protocol";
import type { z } from "zod";
import { adminOnly } from "./contracts.ts";
import { ConflictError, NotFoundError, ValidationError } from "../platform/errors.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import type { createFeedbackService } from "./feedback_service.ts";
import { transaction, type SqliteDatabase } from "../storage/sqlite.ts";

export const normalize = (s: string) =>
  s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
type TermRow = {
  id: string;
  name: string;
  definition: string;
  context: string | null;
  aliases_json: string;
  members_json: string;
  archived_at: string | null;
  updated_at: string;
};
const storedNames = EntityIdSchema.array();
function termDocument({ aliases_json, members_json, ...row }: TermRow) {
  return {
    ...row,
    aliases: storedNames.parse(JSON.parse(aliases_json)),
    members: storedNames.parse(JSON.parse(members_json)),
  };
}
export function createTermsService(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  feedback: ReturnType<typeof createFeedbackService>,
) {
  const activeMember = (id: string) => governance.hasPublicMember(id);
  function document(row: TermRow): BusinessTerm {
    const term = termDocument(row);
    return {
      ...term,
      member_status: Object.fromEntries(
        term.members.map((k) => [k, activeMember(k) ? ("active" as const) : ("offline" as const)]),
      ),
    };
  }
  const terms = (all: boolean) =>
    (
      db
        .prepare(
          "SELECT * FROM business_term " +
            (all ? "" : "WHERE archived_at IS NULL ") +
            "ORDER BY name",
        )
        .all() as TermRow[]
    ).map(document);
  function getTerm(id: string) {
    const row = db.prepare("SELECT * FROM business_term WHERE id=?").get(id) as TermRow | undefined;
    if (!row) throw new NotFoundError("业务术语不存在，请刷新列表后重试");
    return document(row);
  }
  function saveTerm(id: string, data: TermInput) {
    const t = TermInputSchema.parse(data);
    for (const member of t.members ?? [])
      if (!activeMember(member))
        throw new ValidationError("只能关联当前公开的数据源、字段或官方认证积木");
    const other = db.prepare("SELECT id FROM business_term WHERE name=? AND id<>?").get(t.name, id);
    if (other) throw new ConflictError("术语名称已存在，请改用其他名称");
    db.prepare(
      `INSERT INTO business_term(id,name,definition,context,aliases_json,members_json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,definition=excluded.definition,context=excluded.context,aliases_json=excluded.aliases_json,members_json=excluded.members_json,updated_at=CURRENT_TIMESTAMP`,
    ).run(
      id,
      t.name,
      t.definition,
      t.context ?? null,
      JSON.stringify(t.aliases ?? []),
      JSON.stringify(t.members ?? []),
    );
    return getTerm(id);
  }
  function termArchive(p: Principal, id: string, archive: boolean) {
    adminOnly(p);
    getTerm(id);
    db.prepare(
      "UPDATE business_term SET archived_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
    ).run(archive ? new Date().toISOString() : null, id);
    return getTerm(id);
  }
  return {
    listActive: () => terms(false),
    listAdmin: (p: Principal) => {
      adminOnly(p);
      return terms(true);
    },
    create(p: Principal, rawInput: z.input<typeof TermCreateInputSchema>) {
      adminOnly(p);
      const { feedback_topic_key, ...input } = TermCreateInputSchema.parse(rawInput);
      return transaction(db, () => {
        const term = saveTerm(randomUUID(), input);
        if (feedback_topic_key)
          feedback.resolve(p, feedback_topic_key, { status: "accepted", note: term.name });
        return term;
      });
    },
    update: (p: Principal, id: string, input: z.input<typeof TermUpdateInputSchema>) => {
      adminOnly(p);
      const { name, definition, context, aliases, members } = getTerm(id);
      return saveTerm(id, {
        name,
        definition,
        context,
        aliases,
        members,
        ...TermUpdateInputSchema.parse(input),
      });
    },
    archive: (p: Principal, id: string) => termArchive(p, id, true),
    restore: (p: Principal, id: string) => termArchive(p, id, false),
  };
}
