import { parseArgs } from "node:util";
import { localAdmin } from "../core/auth.ts";
import type { AccessPack } from "../protocol/accounts.ts";
import { withAccounts } from "./account_store.ts";

/** Resolves `--pack` (id or name) and `--pack-id` (exact id) flags, failing closed on ambiguity. */
export function resolveCliPackIds(
  known: readonly Pick<AccessPack, "id" | "name">[],
  options: { allPacks?: boolean; pack?: readonly string[]; packId?: readonly string[] },
): string[] {
  if (options.allPacks) return known.map((p) => p.id);
  const resolved: string[] = [];
  for (const id of options.packId ?? []) {
    const matched = known.find((p) => p.id === id);
    if (!matched) throw new Error(`未知数据权限包 ID「${id}」`);
    resolved.push(matched.id);
  }
  for (const token of options.pack ?? []) {
    const matches = known.filter((p) => p.id === token || p.name === token);
    if (matches.length === 0) throw new Error(`未知数据权限包「${token}」`);
    if (matches.length > 1) {
      const detail = matches.map((p) => `${p.name}（id=${p.id}）`).join("、");
      throw new Error(
        `数据权限包参数「${token}」同时命中多个配置包（${detail}），请改用精确的 --pack-id`,
      );
    }
    resolved.push(matches[0]!.id);
  }
  return [...new Set(resolved)];
}

if (import.meta.main) {
  const repeated = { type: "string", multiple: true } as const;
  const {
    positionals: [email, name, role = "user"],
    values: { org, dept, pack, "pack-id": packId, "all-packs": allPacks },
  } = parseArgs({
    allowPositionals: true,
    options: {
      org: repeated,
      dept: repeated,
      pack: repeated,
      "pack-id": repeated,
      "all-packs": { type: "boolean" },
    },
  });
  if (!email || !name)
    throw new Error(
      "Usage: create_user <email> <name> [user|admin] [--org name] [--dept id] [--pack id-or-name] [--pack-id id] [--all-packs]",
    );
  const user = await withAccounts(({ users, accessPacks, authMode }) => {
    if (authMode === "password" && !process.env.PA_USER_PASSWORD)
      throw new Error("密码登录模式须设置 PA_USER_PASSWORD");
    const known = accessPacks.list(localAdmin);
    const packIds = resolveCliPackIds(known, { allPacks, pack, packId });
    return users.create(localAdmin, {
      email,
      name,
      role,
      ...(authMode === "password" && { password: process.env.PA_USER_PASSWORD }),
      orgScope:
        role === "admin" && !org && !dept
          ? { kind: "all" }
          : { kind: "scoped", organizations: org, department_ids: dept },
      packIds,
    });
  });
  console.log(user.id);
}
