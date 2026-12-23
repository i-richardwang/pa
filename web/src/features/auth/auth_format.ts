import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import { authErrorMessage, authStatusMessage } from "@pa/server/console-protocol";
import { parseAppErrorPayload } from "#/lib/errors";

const OAUTH_SCOPE_TITLES: Record<string, string> = {
  mcp: "按你的数据权限使用 PA 分析工具",
  offline_access: "在本次会话结束后继续访问",
  openid: "确认你的账号身份",
  profile: "读取账号资料",
  email: "读取邮箱地址",
};

export function describeOAuthScope(scope: string): string {
  return OAUTH_SCOPE_TITLES[scope] ?? scope;
}

const ACCOUNT_CLAIM_TITLES: Record<string, string> = {
  name: "姓名",
  email: "邮箱",
  picture: "头像",
};

export function describeAccountClaims(claims: readonly string[]): string {
  return `读取账号信息：${claims.map((claim) => ACCOUNT_CLAIM_TITLES[claim] ?? claim).join("、")}`;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whom the answer goes to: the host for a web address, otherwise the app scheme as well. A loopback
 * address says little by itself, so it is named for what it is.
 */
export function describeRedirectTarget(redirectUri: string): string {
  if (!URL.canParse(redirectUri)) return redirectUri;
  const { protocol, host, hostname } = new URL(redirectUri);
  if (LOOPBACK_HOSTS.has(hostname)) return `这台电脑上的程序（${host}）`;
  return /^https?:$/.test(protocol) ? host : `${protocol}//${host}`;
}

type ParsedOAuthConsentParams = {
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

type OrgScopeSummary =
  | { kind: "all"; label: string }
  | { kind: "empty"; label: string }
  | { kind: "scoped"; organizations: string[]; departments: string[] };

export function summarizeOrgScope(
  scope: OrgScope,
  directory?: KernelOrgDirectoryView,
): OrgScopeSummary {
  if (scope.kind === "all") {
    return { kind: "all", label: "全部组织" };
  }
  const organizations = scope.organizations ?? [];
  const departmentNameById = new Map(
    (directory?.departments ?? []).map((dept) => [dept.department_id, dept.department_name]),
  );
  const departments = (scope.department_ids ?? []).map(
    (deptId) => departmentNameById.get(deptId) ?? deptId,
  );
  if (organizations.length === 0 && departments.length === 0) {
    return { kind: "empty", label: "未开通，请联系管理员" };
  }
  return { kind: "scoped", organizations, departments };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function resolveAuthErrorMessage(
  body: unknown,
  fallbackMessage: string,
  status?: number,
): string {
  const structured = parseAppErrorPayload(body);
  if (structured) return structured.message;
  if (isRecord(body)) {
    const code = typeof body.error === "string" ? body.error : body.code;
    const mapped = authErrorMessage(code);
    if (mapped) return mapped;
  }
  if (status === 429) return authStatusMessage(429) ?? fallbackMessage;
  // What the fallback asks to correct is not what went wrong.
  if (status !== undefined && status >= 500) return "服务暂时不可用，请稍后重试";
  return fallbackMessage;
}
