import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import {
  describeOAuthScope,
  formatDateTime,
  formatSensitiveScope,
  parseOAuthConsentParams,
  summarizeOrgScope,
} from "./auth_format";
import { ConsentPage, LoginPage } from "./index";
import { sanitizeRedirect } from "./redirect";

describe("sanitizeRedirect", () => {
  test("阻止外部协议、协议相对路径、反斜杠、控制字符与登录页循环", () => {
    expect(sanitizeRedirect("//evil.com")).toBe("/boards");
    expect(sanitizeRedirect("//evil.com/path")).toBe("/boards");
    expect(sanitizeRedirect("https://evil.com")).toBe("/boards");
    expect(sanitizeRedirect("http://evil.com/boards")).toBe("/boards");
    expect(sanitizeRedirect("javascript:alert(1)")).toBe("/boards");
    expect(sanitizeRedirect("/\\evil.com")).toBe("/boards");
    expect(sanitizeRedirect("/\t/evil.com")).toBe("/boards");
    expect(sanitizeRedirect("/login")).toBe("/boards");
    expect(sanitizeRedirect("/login?redirect=/boards")).toBe("/boards");
    expect(sanitizeRedirect("")).toBe("/boards");
    expect(sanitizeRedirect(null)).toBe("/boards");
    expect(sanitizeRedirect(undefined)).toBe("/boards");
  });

  test("允许合法站内相对路径并保留查询参数与锚点", () => {
    expect(sanitizeRedirect("/explore?metric=active_headcount")).toBe(
      "/explore?metric=active_headcount",
    );
    expect(sanitizeRedirect("/boards/board_1?tab=overview#top")).toBe(
      "/boards/board_1?tab=overview#top",
    );
    expect(sanitizeRedirect("/catalog")).toBe("/catalog");
  });
});

describe("OAuth 权限翻译与参数解析", () => {
  test("将标准与 MCP scope 映射为中文说明，未知 scope 保留原名", () => {
    expect(describeOAuthScope("mcp")).toBe("按你的数据权限使用 PA 分析工具");
    expect(describeOAuthScope("offline_access")).toBe("在本次会话结束后继续访问");
    expect(describeOAuthScope("openid")).toBe("确认你的账号身份");
    expect(describeOAuthScope("profile")).toBe("读取账号资料");
    expect(describeOAuthScope("email")).toBe("读取邮箱地址");
    expect(describeOAuthScope("custom:scope")).toBe("custom:scope");
  });

  test("解析签名 OAuth 查询参数与 claims.userinfo，容忍非法 JSON claims", () => {
    const query = new URLSearchParams({
      client_id: "client_123",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile mcp offline_access",
      sig: "signed_token",
      claims: JSON.stringify({ userinfo: { email: null, name: null } }),
    }).toString();

    const parsed = parseOAuthConsentParams(`?${query}`);
    expect(parsed.isSigned).toBe(true);
    expect(parsed.clientId).toBe("client_123");
    expect(parsed.redirectUri).toBe("https://app.example.com/callback");
    expect(parsed.scopes).toEqual(["openid", "profile", "mcp", "offline_access"]);
    expect(parsed.userInfoClaims).toEqual(["email", "name"]);

    const unsigned = parseOAuthConsentParams("?client_id=unverified&claims=%7Bbroken");
    expect(unsigned.isSigned).toBe(false);
    expect(unsigned.userInfoClaims).toEqual([]);
  });
});

describe("账户权限与日期格式化", () => {
  test("汇总全公司、受限组织与空组织范围", () => {
    expect(summarizeOrgScope({ kind: "all" })).toEqual({ kind: "all", label: "全公司" });
    expect(summarizeOrgScope({ kind: "scoped" })).toEqual({
      kind: "empty",
      label: "未授权（暂无可查组织范围，请联系管理员开通）",
    });
    expect(
      summarizeOrgScope({
        kind: "scoped",
        organizations: ["技术部"],
        department_ids: ["dept_1"],
      }),
    ).toEqual({
      kind: "scoped",
      organizations: ["技术部"],
      departments: ["dept_1"],
    });
  });

  test("格式化敏感域名称与空日期兜底", () => {
    expect(formatSensitiveScope("restricted_metrics")).toBe("受限指标");
    expect(formatSensitiveScope("restricted_detail")).toBe("实名明细");
    expect(formatSensitiveScope("custom_domain")).toBe("custom_domain");
    expect(formatDateTime(null, "未使用")).toBe("未使用");
    expect(formatDateTime("not-a-date", "永不过期")).toBe("永不过期");
    expect(formatDateTime("2026-05-01T08:30:00.000Z")).toMatch(/2026/);
  });
});

test("SSR 安全：无 window 环境下渲染 LoginPage 与 ConsentPage 不抛错", () => {
  expect(typeof window).toBe("undefined");
  const queryClient = new QueryClient();

  const loginHtml = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <LoginPage redirect="/explore?metric=active_headcount" />
    </QueryClientProvider>,
  );
  expect(loginHtml).toContain("欢迎");
  expect(loginHtml).toContain("邮箱");
  expect(loginHtml).toContain("密码");
  expect(loginHtml).toContain("登录");

  const consentHtml = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ConsentPage searchStr="?client_id=unverified" />
    </QueryClientProvider>,
  );
  expect(consentHtml).toContain("授权客户端访问 PA");
  expect(consentHtml).toContain("授权请求无效或已过期");
  expect(consentHtml).not.toContain("unverified");
});
