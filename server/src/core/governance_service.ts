import { randomUUID } from "node:crypto";
import type { SemanticCatalog } from "@pa/semantic";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import { ConflictError, NotFoundError, ValidationError } from "../engine/errors.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  adminOnly,
  historyPage,
  page,
  name,
  names,
  authorization,
  transaction,
} from "./contracts.ts";
import { type Auth, userAuthorization } from "./auth.ts";

export const normalize = (s: string) =>
  s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
export const termInput = z.strictObject({
  name,
  definition: z.string().trim().min(1).max(8000),
  context: z.string().max(8000).nullish(),
  aliases: names.optional(),
  members: names.optional(),
});
export const termCreate = termInput.extend({ feedback_topic_key: name.optional() });
export const feedbackInput = z.strictObject({
  ask: name,
  detail: z.string().max(8000).default(""),
});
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
export function createGovernance(db: SqliteDatabase, catalog: SemanticCatalog, auth?: Auth) {
  const terms = (all: boolean) =>
    (
      db
        .prepare(
          "SELECT * FROM business_term " +
            (all ? "" : "WHERE archived_at IS NULL ") +
            "ORDER BY name",
        )
        .all() as TermRow[]
    ).map(termDocument);
  function getTerm(id: string) {
    const row = db.prepare("SELECT * FROM business_term WHERE id=?").get(id) as TermRow | undefined;
    if (!row) throw new NotFoundError("Term unavailable");
    return termDocument(row);
  }
  function saveTerm(p: Principal, id: string, data: z.infer<typeof termInput>) {
    adminOnly(p);
    const t = termInput.parse(data);
    for (const member of t.members ?? [])
      if (
        !catalog.metrics.has(member) &&
        !catalog.dimensions.has(member) &&
        !catalog.manifest.domains.some((d) => d.id === member)
      )
        throw new ValidationError("Unknown term member");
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
  const businessTerms = {
    listActive: () => terms(false),
    listAdmin: (p: Principal) => {
      adminOnly(p);
      return terms(true);
    },
    create(p: Principal, { feedback_topic_key, ...input }: z.infer<typeof termCreate>) {
      return transaction(db, () => {
        const term = saveTerm(p, randomUUID(), input);
        if (feedback_topic_key)
          feedback.resolve(p, feedback_topic_key, { status: "accepted", note: term.name });
        return term;
      });
    },
    update: (p: Principal, id: string, input: Partial<z.infer<typeof termInput>>) => {
      adminOnly(p);
      const { name, definition, context, aliases, members } = getTerm(id);
      return saveTerm(p, id, {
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
  const feedback = {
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
          "SELECT topic_key,status,COUNT(*) AS count,max(created_at) AS last_seen, max(note) AS note, json_group_array(json_object('id',id,'ask',ask,'detail',detail)) AS entries FROM feedback WHERE (? IS NULL OR status=?) GROUP BY topic_key,status ORDER BY last_seen DESC,topic_key LIMIT ? OFFSET ?",
        )
        .all(status ?? null, status ?? null, limit, offset)
        .map((row) => {
          const { entries, ...r } = row as {
            entries: string;
            topic_key: string;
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
  const usage = {
    log(p: Principal, capability: string, outcome: "ok" | "error", duration_ms: number) {
      db.prepare(
        "INSERT INTO usage_log(user_id,capability,outcome,duration_ms) VALUES(?,?,?,?)",
      ).run(p.userId, capability, outcome, Math.round(duration_ms));
    },
    summary(p: Principal, input: unknown = {}) {
      adminOnly(p);
      const { limit, offset, days } = historyPage.parse(input);
      return db
        .prepare(
          "SELECT capability,outcome,count(*) AS count,avg(duration_ms) AS avg_duration_ms FROM usage_log WHERE created_at >= datetime('now',?) GROUP BY capability,outcome ORDER BY count DESC,capability,outcome LIMIT ? OFFSET ?",
        )
        .all(`-${days} days`, limit, offset);
    },
  };
  function accounts() {
    if (!auth) throw new ValidationError("Accounts require authenticated mode");
    return auth;
  }
  async function findUser(id: string) {
    const u = await (await accounts().$context).internalAdapter.findUserById(id);
    if (!u) throw new NotFoundError("User unavailable");
    return u;
  }
  function checkedGrant(input: unknown) {
    const a = authorization.parse(input);
    if (
      a.sensitiveScopes.some((id) => !catalog.policies.sensitive_domains.some((s) => s.id === id))
    )
      throw new ValidationError("Unknown sensitive scope");
    return a;
  }
  function grant(id: string, a: z.infer<typeof authorization>) {
    db.prepare(
      "INSERT INTO user_authorization(user_id,role,org_scope_json,sensitive_scopes_json) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,org_scope_json=excluded.org_scope_json,sensitive_scopes_json=excluded.sensitive_scopes_json,updated_at=CURRENT_TIMESTAMP",
    ).run(id, a.role, JSON.stringify(a.orgScope), JSON.stringify(a.sensitiveScopes));
    return a;
  }
  const users = {
    async list(p: Principal, input: unknown = {}) {
      adminOnly(p);
      const { limit, offset } = page.parse(input);
      const ctx = await accounts().$context;
      const rows = await ctx.internalAdapter.listUsers(limit, offset, {
        field: "createdAt",
        direction: "desc",
      });
      return rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        banned: Reflect.get(u, "banned") ?? false,
        ...userAuthorization(db, u, catalog),
      }));
    },
    async create(p: Principal, input: unknown) {
      adminOnly(p);
      const u = authorization
        .partial()
        .extend({ name, email: z.email(), password: z.string().min(8).max(128) })
        .parse(input);
      const a = checkedGrant({
        role: u.role ?? "viewer",
        orgScope: u.orgScope ?? { kind: "scoped" },
        sensitiveScopes: u.sensitiveScopes ?? [],
      });
      const api = accounts(),
        ctx = await api.$context;
      if (await ctx.internalAdapter.findUserByEmail(u.email))
        throw new ConflictError("Email already registered");
      const { user } = await api.api.createUser({
        body: { name: u.name, email: u.email, password: u.password, role: "user" },
      });
      try {
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          banned: false,
          ...grant(user.id, a),
        };
      } catch (e) {
        await ctx.internalAdapter.deleteUser(user.id);
        throw e;
      }
    },
    async updateAuthorization(p: Principal, id: string, input: unknown) {
      adminOnly(p);
      await findUser(id);
      return grant(id, checkedGrant(input));
    },
    async resetPassword(p: Principal, id: string, password: unknown) {
      adminOnly(p);
      await findUser(id);
      const ctx = await accounts().$context;
      await ctx.internalAdapter.updatePassword(
        id,
        await ctx.password.hash(z.string().min(8).max(128).parse(password)),
      );
      await ctx.internalAdapter.deleteUserSessions(id);
      return { ok: true };
    },
    async setBanned(p: Principal, id: string, banned: boolean, reason?: string) {
      adminOnly(p);
      if (banned && id === p.userId) throw new ValidationError("Cannot ban your own account");
      await findUser(id);
      const ctx = await accounts().$context;
      await ctx.internalAdapter.updateUser(id, {
        banned: z.boolean().parse(banned),
        banReason: banned ? (reason ?? null) : null,
        banExpires: null,
      });
      if (banned) await ctx.internalAdapter.deleteUserSessions(id);
      return { banned };
    },
  };
  const keys = {
    async create(p: Principal, label: string) {
      const k = await accounts().api.createApiKey({
        body: { userId: p.userId, name: name.parse(label) },
      });
      return { id: k.id, name: k.name, key: k.key };
    },
    async list(p: Principal) {
      const ctx = await accounts().$context;
      return ctx.adapter.findMany({
        model: "apikey",
        where: [{ field: "referenceId", value: p.userId }],
        select: ["id", "name", "start", "createdAt", "expiresAt", "enabled"],
      });
    },
    async revoke(p: Principal, id: string) {
      const ctx = await accounts().$context;
      const count = await ctx.adapter.deleteMany({
        model: "apikey",
        where: [
          { field: "id", value: id },
          { field: "referenceId", value: p.userId },
        ],
      });
      if (!count) throw new NotFoundError("Key unavailable");
      return { ok: true };
    },
  };
  return { businessTerms, feedback, usage, users, keys };
}
export type Governance = ReturnType<typeof createGovernance>;
