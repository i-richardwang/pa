import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
  names,
  termInput,
  type termCreateInputDto as termCreate,
  type SemanticCatalog,
} from "@pa/semantic";
import { adminOnly, transaction } from "./contracts.ts";
import { ConflictError, NotFoundError, ValidationError } from "../engine/errors.ts";
import type { createFeedbackService } from "./feedback_service.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Principal } from "../engine/access_control.ts";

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
function termDocument({ aliases_json, members_json, ...row }: TermRow) {
  return {
    ...row,
    aliases: names.parse(JSON.parse(aliases_json)),
    members: names.parse(JSON.parse(members_json)),
  };
}
export function createTermsService(
  db: SqliteDatabase,
  catalog: SemanticCatalog,
  feedback: ReturnType<typeof createFeedbackService>,
) {
  function activeMember(id: string) {
    const member = catalog.metrics.get(id) ?? catalog.dimensions.get(id);
    return member ? !member.internal : catalog.manifest.domains.some((d) => d.id === id);
  }
  function document(row: TermRow) {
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
    if (!row) throw new NotFoundError("Term unavailable");
    return document(row);
  }
  function saveTerm(id: string, data: z.infer<typeof termInput>) {
    const t = termInput.parse(data);
    for (const member of t.members ?? [])
      if (!activeMember(member)) throw new ValidationError("只能关联当前目录中的公开成员");
    const other = db.prepare("SELECT id FROM business_term WHERE name=? AND id<>?").get(t.name, id);
    if (other) throw new ConflictError("Term name already used");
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
    create(p: Principal, { feedback_topic_key, ...input }: z.infer<typeof termCreate>) {
      adminOnly(p);
      return transaction(db, () => {
        const term = saveTerm(randomUUID(), input);
        if (feedback_topic_key)
          feedback.resolve(p, feedback_topic_key, { status: "accepted", note: term.name });
        return term;
      });
    },
    update: (p: Principal, id: string, input: Partial<z.infer<typeof termInput>>) => {
      adminOnly(p);
      const { name, definition, context, aliases, members } = getTerm(id);
      return saveTerm(id, {
        name,
        definition,
        context,
        aliases,
        members,
        ...termInput.partial().parse(input),
      });
    },
    archive: (p: Principal, id: string) => termArchive(p, id, true),
    restore: (p: Principal, id: string) => termArchive(p, id, false),
    resolve: (input: string[], active = terms(false)) => {
      const matched: { term: string; ids: string[] }[] = [],
        ambiguous: typeof matched = [];
      for (const term of input) {
        const ids = active
          .filter((t) => [t.name, ...t.aliases].some((s) => normalize(s) === normalize(term)))
          .map((t) => t.id);
        if (ids.length) (ids.length > 1 ? ambiguous : matched).push({ term, ids });
      }
      return { matched, ambiguous };
    },
  };
}
