import type { CatalogDto, PrincipalDto } from "@pa/semantic";
import { getErrorMessage } from "#/lib/errors";

export const ROLE_LABELS: Record<PrincipalDto["role"], string> = {
  admin: "管理员",
  analyst: "分析师",
  viewer: "查看者",
};

const OAUTH_SCOPE_TITLES: Record<string, string> = {
  mcp: "按你的数据权限使用 PA 分析工具",
  offline_access: "在本次会话结束后继续访问",
  openid: "确认你的账号身份",
  profile: "读取账号资料",
  email: "读取邮箱地址",
};

const SENSITIVE_SCOPE_FALLBACK_LABELS: Record<string, string> = {
  restricted_metrics: "受限指标",
  restricted_detail: "实名明细",
};

const BETTER_AUTH_ERROR_MAP: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不正确。",
  INVALID_PASSWORD: "邮箱或密码不正确。",
  USER_NOT_FOUND: "邮箱或密码不正确。",
  BANNED_USER: "该账号已被停用，请联系管理员。",
  TOO_MANY_REQUESTS: "尝试次数过多，请稍后再试。",
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function describeOAuthScope(scope: string): string {
  return OAUTH_SCOPE_TITLES[scope] ?? scope;
}

export type ParsedOAuthConsentParams = {
  oauthQuery: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  userInfoClaims: string[];
  isSigned: boolean;
};

export function parseOAuthConsentParams(searchStr: string): ParsedOAuthConsentParams {
  const oauthQuery = searchStr.startsWith("?") ? searchStr.slice(1) : searchStr;
  const params = new URLSearchParams(oauthQuery);
  const clientId = params.get("client_id")?.trim() ?? "";
  const redirectUri = params.get("redirect_uri")?.trim() ?? "";
  const sig = params.get("sig")?.trim() ?? "";
  const scopes = (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
  let userInfoClaims: string[] = [];
  const rawClaims = params.get("claims");
  if (rawClaims) {
    try {
      const parsed: unknown = JSON.parse(rawClaims);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "userinfo" in parsed &&
        typeof parsed.userinfo === "object" &&
        parsed.userinfo !== null
      ) {
        userInfoClaims = Object.keys(parsed.userinfo);
      }
    } catch {
      userInfoClaims = [];
    }
  }
  return {
    oauthQuery,
    clientId,
    redirectUri,
    scopes,
    userInfoClaims,
    isSigned: Boolean(oauthQuery && clientId && sig),
  };
}

export function formatDateTime(iso: string | null | undefined, emptyLabel = "—"): string {
  if (!iso) return emptyLabel;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return emptyLabel;
  return DATE_TIME_FORMATTER.format(parsed);
}

export function formatSensitiveScope(scope: string, catalog?: CatalogDto): string {
  const fromCatalog = catalog?.sensitive_domains?.find((domain) => domain.id === scope)?.title;
  if (fromCatalog) return fromCatalog;
  return SENSITIVE_SCOPE_FALLBACK_LABELS[scope] ?? scope;
}

export type OrgScopeSummary =
  | { kind: "all"; label: string }
  | { kind: "empty"; label: string }
  | { kind: "scoped"; organizations: string[]; departments: string[] };

export function summarizeOrgScope(
  scope: PrincipalDto["orgScope"],
  catalog?: CatalogDto,
): OrgScopeSummary {
  if (scope.kind === "all") {
    return { kind: "all", label: "全公司" };
  }
  const organizations = scope.organizations ?? [];
  const departmentNameById = new Map(
    (catalog?.org_directory.departments ?? []).map((dept) => [
      dept.department_id,
      dept.department_name,
    ]),
  );
  const departments = (scope.department_ids ?? []).map(
    (deptId) => departmentNameById.get(deptId) ?? deptId,
  );
  if (organizations.length === 0 && departments.length === 0) {
    return { kind: "empty", label: "未授权（暂无可查组织范围，请联系管理员开通）" };
  }
  return { kind: "scoped", organizations, departments };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function resolveAuthErrorMessage(body: unknown, fallbackMessage: string): string {
  if (isRecord(body)) {
    const code = typeof body.code === "string" ? body.code : null;
    if (code && code in BETTER_AUTH_ERROR_MAP) {
      return BETTER_AUTH_ERROR_MAP[code];
    }
    if (
      typeof body.message === "string" &&
      body.message.toLowerCase().includes("invalid email or password")
    ) {
      return "邮箱或密码不正确。";
    }
  }
  return getErrorMessage(body, fallbackMessage);
}
