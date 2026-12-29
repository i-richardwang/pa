import { type ActionAudit, type ActionEnvelope, unaudited } from "../platform/audit.ts";
import { NotFoundError, UnauthorizedError, ValidationError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type ApiKey,
  type CreateApiKeyInput,
  CreateApiKeyInputSchema,
  type CreatedApiKey,
} from "../protocol/accounts.ts";
import type { Accounts } from "./auth.ts";
type KeyRow = {
  id: string;
  name?: string | null;
  start?: string | null;
  createdAt: Date;
  expiresAt?: Date | null;
  lastRequest?: Date | null;
};
function document(k: KeyRow): ApiKey {
  return {
    id: k.id,
    name: k.name ?? null,
    prefix: k.start ?? null,
    created_at: new Date(k.createdAt).toISOString(),
    last_request: k.lastRequest ? new Date(k.lastRequest).toISOString() : null,
    expires_at: k.expiresAt ? new Date(k.expiresAt).toISOString() : null,
  };
}
export function createKeyService(store?: Accounts, audit: ActionAudit = unaudited) {
  function accounts() {
    if (!store) throw new ValidationError("当前未启用账号认证模式，无法管理 API 密钥");
    return store;
  }
  return {
    async create(
      p: Principal,
      input: CreateApiKeyInput,
      browser?: { envelope: ActionEnvelope; headers: Headers },
    ): Promise<CreatedApiKey> {
      const envelope = browser?.envelope ?? {};
      return audit.audited(p, envelope, { action: "api_key_create" }, async () => {
        const { name, expires_in_days } = CreateApiKeyInputSchema.parse(input);
        const { auth, login } = accounts();
        return login.withMemberLock(p.userId, async () => {
          // A browser request may have waited behind a revoke after access() ran.
          if (browser) {
            const session = await auth.api.getSession({
              headers: browser.headers,
              query: { disableRefresh: true, disableCookieCache: true },
            });
            if (session?.user.id !== p.userId) throw new UnauthorizedError();
          }
          if (!login.activeAccount(p.userId)) throw new UnauthorizedError();
          const k = await auth.api.createApiKey({
            body: {
              userId: p.userId,
              name,
              ...(expires_in_days && { expiresIn: expires_in_days * 86400 }),
            },
          });
          return { value: { ...document(k), key: k.key }, audit: { target_id: k.id } };
        });
      });
    },
    async list(p: Principal): Promise<ApiKey[]> {
      const ctx = await accounts().auth.$context;
      const rows = await ctx.adapter.findMany<KeyRow>({
        model: "apikey",
        where: [{ field: "referenceId", value: p.userId }],
        select: ["id", "name", "start", "createdAt", "expiresAt", "lastRequest"],
      });
      return rows.map(document);
    },
    async revoke(p: Principal, id: string, envelope: ActionEnvelope = {}) {
      const entry = { action: "api_key_revoke", target_id: id };
      return audit.audited(p, envelope, entry, async () => {
        const ctx = await accounts().auth.$context;
        const count = await ctx.adapter.deleteMany({
          model: "apikey",
          where: [
            { field: "id", value: id },
            { field: "referenceId", value: p.userId },
          ],
        });
        if (!count) throw new NotFoundError("API 密钥不存在或已撤销");
        return { value: { ok: true } };
      });
    },
  };
}
