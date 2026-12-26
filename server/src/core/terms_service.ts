import { randomUUID } from "node:crypto";
import { EntityIdSchema } from "@pa/kernel/protocol";
import type { z } from "zod";
import { ConflictError, NotFoundError, ValidationError } from "../platform/errors.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type BusinessTerm,
  type TermInput,
  TermInputSchema,
  TermRevisionInputSchema,
  TermUpdateInputSchema,
} from "../protocol/terms.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { adminOnly } from "./contracts.ts";

const TERM_CONFLICT = "业务术语已被其他人修改，请刷新后重试";

type TermRow = {
  id: string;
  revision: number;
  name: string;
  definition: string;
  context: string | null;
  aliases_json: string;
  members_json: string;
  archived_at: string | null;
  updated_at: string;
};
const storedNames = EntityIdSchema.array();
function termDocument({ aliases_json, members_json, revision, ...row }: TermRow) {
  return {
    ...row,
    revision: Number(revision),
    aliases: storedNames.parse(JSON.parse(aliases_json)),
    members: storedNames.parse(JSON.parse(members_json)),
  };
}
export function createTermsService(db: SqliteDatabase, governance: GovernanceDirectory) {
  const activeMember = (id: string) => governance.hasKnownMember(id);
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
  function validateTermData(id: string, data: TermInput): TermInput {
    const t = TermInputSchema.parse(data);
    for (const member of t.members ?? [])
      if (!activeMember(member))
        throw new ValidationError("只能关联当前已发布的非实名数据源、字段或官方指标");
    const other = db.prepare("SELECT id FROM business_term WHERE name=? AND id<>?").get(t.name, id);
    if (other) throw new ConflictError("术语名称已存在，请改用其他名称");
    return t;
  }
  function insertTerm(id: string, data: TermInput): BusinessTerm {
    const t = validateTermData(id, data);
    db.prepare(
      `INSERT INTO business_term(id,name,definition,context,aliases_json,members_json,revision) VALUES(?,?,?,?,?,?,1)`,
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
  function termArchive(
    p: Principal,
    id: string,
    rawInput: z.input<typeof TermRevisionInputSchema>,
    archive: boolean,
  ): BusinessTerm {
    adminOnly(p);
    const { revision } = TermRevisionInputSchema.parse(rawInput);
    return transaction(db, () => {
      const existing = getTerm(id);
      if (existing.revision !== revision) throw new ConflictError(TERM_CONFLICT);
      const updated = db
        .prepare(
          "UPDATE business_term SET archived_at=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id",
        )
        .get(archive ? new Date().toISOString() : null, id, revision);
      if (!updated) throw new ConflictError(TERM_CONFLICT);
      return getTerm(id);
    });
  }
  return {
    listActive: () => terms(false),
    /** Active terms with `members` dynamically filtered to what the viewer can actually see. */
    listVisible: (visibleMemberIds: ReadonlySet<string>) =>
      terms(false).map(({ id, name, definition, context, aliases, members }) => ({
        id,
        name,
        definition,
        context,
        aliases,
        members: members.filter((m) => activeMember(m) && visibleMemberIds.has(m)),
      })),
    listAdmin: (p: Principal) => {
      adminOnly(p);
      return terms(true);
    },
    create(p: Principal, rawInput: z.input<typeof TermInputSchema>) {
      adminOnly(p);
      const input = TermInputSchema.parse(rawInput);
      return transaction(db, () => insertTerm(randomUUID(), input));
    },
    update: (p: Principal, id: string, rawInput: z.input<typeof TermUpdateInputSchema>) => {
      adminOnly(p);
      const { revision, ...patch } = TermUpdateInputSchema.parse(rawInput);
      return transaction(db, () => {
        const existing = getTerm(id);
        if (existing.revision !== revision) throw new ConflictError(TERM_CONFLICT);
        const { name, definition, context, aliases, members } = existing;
        const t = validateTermData(id, { name, definition, context, aliases, members, ...patch });
        const updated = db
          .prepare(
            "UPDATE business_term SET name=?,definition=?,context=?,aliases_json=?,members_json=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id",
          )
          .get(
            t.name,
            t.definition,
            t.context ?? null,
            JSON.stringify(t.aliases ?? []),
            JSON.stringify(t.members ?? []),
            id,
            revision,
          );
        if (!updated) throw new ConflictError(TERM_CONFLICT);
        return getTerm(id);
      });
    },
    archive: (p: Principal, id: string, rawInput: z.input<typeof TermRevisionInputSchema>) =>
      termArchive(p, id, rawInput, true),
    restore: (p: Principal, id: string, rawInput: z.input<typeof TermRevisionInputSchema>) =>
      termArchive(p, id, rawInput, false),
  };
}
