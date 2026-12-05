import type { z } from "zod";
import { createApiKeyInputDto } from "@pa/semantic";
import type { Auth } from "./auth.ts";
import { NotFoundError, ValidationError } from "../engine/errors.ts";
import type { Principal } from "../engine/access_control.ts";
type KeyRow = {
  id: string;
  name?: string | null;
  start?: string | null;
  createdAt: Date;
  expiresAt?: Date | null;
  lastRequest?: Date | null;
};
function document(k: KeyRow) {
  return {
    id: k.id,
    name: k.name ?? null,
    prefix: k.start ?? null,
    created_at: new Date(k.createdAt).toISOString(),
    last_request: k.lastRequest ? new Date(k.lastRequest).toISOString() : null,
    expires_at: k.expiresAt ? new Date(k.expiresAt).toISOString() : null,
  };
}
export function createKeyService(auth?: Auth) {
  function accounts() {
    if (!auth) throw new ValidationError("Accounts require authenticated mode");
    return auth;
  }
  return {
    async create(p: Principal, input: z.input<typeof createApiKeyInputDto>) {
      const { name, expires_in_days } = createApiKeyInputDto.parse(input);
      const k = await accounts().api.createApiKey({
        body: {
          userId: p.userId,
          name,
          ...(expires_in_days && { expiresIn: expires_in_days * 86400 }),
        },
      });
      return { ...document(k), key: k.key };
    },
    async list(p: Principal) {
      const ctx = await accounts().$context;
      const rows = await ctx.adapter.findMany<KeyRow>({
        model: "apikey",
        where: [{ field: "referenceId", value: p.userId }],
        select: ["id", "name", "start", "createdAt", "expiresAt", "lastRequest"],
      });
      return rows.map(document);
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
}
