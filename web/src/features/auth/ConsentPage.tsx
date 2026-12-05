import { useQuery } from "@tanstack/react-query";
import { ShieldCheckIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { getErrorMessage } from "#/lib/errors";
import { publicOAuthClientQueryOptions } from "#/queries";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ViewPageLoading,
} from "#/ui/index";
import {
  describeOAuthScope,
  parseOAuthConsentParams,
  resolveAuthErrorMessage,
} from "./auth_format";

export type ConsentPageProps = {
  searchStr?: string;
  onRedirect?: (url: string) => void;
};

type ConsentResponse = {
  url?: string;
  redirect?: boolean;
};

export function ConsentPage({ searchStr, onRedirect }: ConsentPageProps): ReactElement {
  const [rawBrowserSearch, setRawBrowserSearch] = useState("");
  const [hydrated, setHydrated] = useState(searchStr !== undefined);
  useEffect(() => {
    if (searchStr === undefined && typeof window !== "undefined") {
      setRawBrowserSearch(window.location.search);
      setHydrated(true);
    }
  }, [searchStr]);

  const effectiveSearch = searchStr ?? rawBrowserSearch;
  const parsed = useMemo(() => parseOAuthConsentParams(effectiveSearch), [effectiveSearch]);

  const clientQuery = useQuery({
    ...publicOAuthClientQueryOptions({
      client_id: parsed.clientId,
      oauth_query: parsed.oauthQuery,
    }),
    enabled: hydrated && parsed.isSigned,
  });

  const verifiedClient =
    parsed.isSigned && clientQuery.isSuccess && clientQuery.data.client_id === parsed.clientId
      ? clientQuery.data
      : null;
  const isChecking = !hydrated || (parsed.isSigned && clientQuery.isPending);
  const verified = verifiedClient !== null;

  const [pendingDecision, setPendingDecision] = useState<"accept" | "deny" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const clientName = verifiedClient?.client_name?.trim() || verifiedClient?.client_id || "";

  async function decide(accept: boolean): Promise<void> {
    if (!verified || pendingDecision !== null) return;
    setPendingDecision(accept ? "accept" : "deny");
    setSubmitError(null);
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accept,
          oauth_query: parsed.oauthQuery,
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setSubmitError(
          resolveAuthErrorMessage(body, "提交授权决定失败，请重试或从客户端重新连接。"),
        );
        setPendingDecision(null);
        return;
      }
      const payload = (body ?? {}) as ConsentResponse;
      if (typeof payload.url === "string" && payload.url) {
        if (onRedirect) {
          onRedirect(payload.url);
        } else if (typeof window !== "undefined") {
          window.location.assign(payload.url);
        }
        return;
      }
      setSubmitError("未收到有效的回调地址，请从客户端重新连接。");
      setPendingDecision(null);
    } catch (caught) {
      setSubmitError(getErrorMessage(caught, "提交失败，请重试或从客户端重新连接。"));
      setPendingDecision(null);
    }
  }

  return (
    <main className="flex min-h-svh w-full items-center justify-center bg-pa-canvas px-6 py-10 text-pa-fg">
      <Card className="w-full max-w-[440px] rounded-xl border-pa-line shadow-login">
        <CardHeader className="gap-3 p-8 pb-5">
          <div className="flex items-center gap-3">
            <Avatar aria-hidden="true" size="sm" tone="ink">
              PA
            </Avatar>
            <Badge>
              <ShieldCheckIcon aria-hidden="true" />
              OAuth 授权
            </Badge>
          </div>
          <CardTitle className="font-serif text-xl font-normal text-pa-fg">
            <h1>授权客户端访问 PA</h1>
          </CardTitle>
          {verified ? (
            <CardDescription className="text-sm text-pa-fg-soft">
              {clientName} 请求访问你的人员分析工作区。
            </CardDescription>
          ) : null}
        </CardHeader>

        <div className="flex flex-col gap-5 px-8 pb-8">
          {isChecking ? (
            <div className="flex flex-col items-center gap-3 py-6" role="status">
              <ViewPageLoading />
              <p className="text-pa-muted text-sm">正在验证授权请求…</p>
            </div>
          ) : verified ? (
            <dl className="flex flex-col gap-3.5 rounded-xl bg-pa-canvas p-4 text-sm">
              <div className="flex flex-col gap-1">
                <dt className="text-pa-muted text-xs">客户端自报名称</dt>
                <dd className="break-all font-medium text-pa-fg">{clientName}</dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-pa-muted text-xs">客户端标识</dt>
                <dd className="break-all font-mono text-xs text-pa-fg-soft">
                  {verifiedClient.client_id}
                </dd>
              </div>
              {parsed.redirectUri ? (
                <div className="flex flex-col gap-1">
                  <dt className="text-pa-muted text-xs">授权后返回</dt>
                  <dd className="break-all font-mono text-xs text-pa-fg-soft">
                    {parsed.redirectUri}
                  </dd>
                </div>
              ) : null}
              {parsed.scopes.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <dt className="text-pa-muted text-xs">申请的权限</dt>
                  <dd>
                    <ul className="flex flex-col gap-1.5">
                      {parsed.scopes.map((scope) => (
                        <li className="flex items-start gap-2 text-sm text-pa-fg" key={scope}>
                          <Badge className="mt-0.5 font-mono">{scope}</Badge>
                          <span className="leading-5">{describeOAuthScope(scope)}</span>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
              ) : null}
              {parsed.userInfoClaims.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <dt className="text-pa-muted text-xs">申请的账号信息</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {parsed.userInfoClaims.map((claim) => (
                      <Badge key={claim}>{claim}</Badge>
                    ))}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <Alert variant="error">
              <AlertTitle>授权请求无效或已过期</AlertTitle>
              <AlertDescription>
                未通过服务端签名校验，请关闭此页并从客户端重新发起连接。
              </AlertDescription>
            </Alert>
          )}

          {submitError ? (
            <Alert variant="error">
              <AlertTitle>{submitError}</AlertTitle>
            </Alert>
          ) : null}

          <div className="flex items-center justify-end gap-3 pt-1">
            <Button
              disabled={!verified || pendingDecision !== null}
              loading={pendingDecision === "deny"}
              onClick={() => void decide(false)}
              variant="subtle"
            >
              拒绝
            </Button>
            <Button
              disabled={!verified || pendingDecision !== null}
              loading={pendingDecision === "accept"}
              onClick={() => void decide(true)}
              variant="filled"
            >
              允许访问
            </Button>
          </div>
        </div>
      </Card>
    </main>
  );
}
