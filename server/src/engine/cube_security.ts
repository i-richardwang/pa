import type { CubeSecurityContext } from "../ports/cube_gateway.js";
import type { Principal } from "../contracts/principal.js";

export const CUBE_ACCESS_GROUP = {
  full: "pa_full",
  scoped: "pa_scoped",
  service: "pa_service",
} as const;

// 策略组仅按 accessScope 映射，新增角色前须确认该映射仍然适用。
export const DATA_ROLES = new Set(["user", "admin"]);

export class AuthzError extends Error {}

export function cubeSecurityContext(principal: Principal): CubeSecurityContext {
  if (!principal.roles.some((role) => DATA_ROLES.has(role))) {
    throw new AuthzError("当前账号没有数据访问角色，请联系管理员开通");
  }
  if (principal.accessScope.kind === "limited" && principal.accessScope.values.length === 0) {
    throw new AuthzError("尚未获授任何数据范围，请联系管理员开通");
  }
  return {
    subject: principal.email,
    groups: [
      principal.accessScope.kind === "all" ? CUBE_ACCESS_GROUP.full : CUBE_ACCESS_GROUP.scoped,
    ],
    accessScope: principal.accessScope,
  };
}

// 仅用于数据时效等系统级查询，不得用于用户请求。
export const SERVICE_CUBE_CONTEXT: CubeSecurityContext = {
  subject: "pa-service",
  groups: [CUBE_ACCESS_GROUP.service],
  accessScope: { kind: "all" },
};
