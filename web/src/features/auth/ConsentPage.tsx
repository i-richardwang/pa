import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { type ReactElement, useEffect, useId, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { parseAppErrorPayload } from "#/lib/errors";
import { publicOAuthClientQueryOptions, sessionQueryOptions } from "#/queries";
import { mayPass } from "#/shared/LoadFailure";
import { Button, MetaList } from "#/ui/index";
import { AuthFrame } from "./AuthFrame";
import {
  describeAccountClaims,
  describeOAuthScope,
  describeRedirectTarget,
  parseOAuthConsentParams,
  resolveAuthErrorMessage,
} from "./auth_format";

type ConsentPageProps = {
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
  const account = useQuery({ ...sessionQueryOptions, enabled: verified }).data?.principal;

  const [pendingDecision, setPendingDecision] = useState<"accept" | "deny" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** The answer went to a program, which leaves this page open behind it. */
  const [answered, setAnswered] = useState<{ accepted: boolean; url: string } | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();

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
          resolveAuthErrorMessage(body, "提交失败，请重试或从客户端重新连接", response.status),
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
        if (!/^https?:/i.test(payload.url)) setAnswered({ accepted: accept, url: payload.url });
        return;
      }
      setSubmitError("未收到有效的回调地址，请从客户端重新连接");
      setPendingDecision(null);
    } catch (caught) {
      setSubmitError(parseAppErrorPayload(caught)?.message ?? "提交失败，请重试或从客户端重新连接");
      setPendingDecision(null);
    }
  }

  if (isChecking) {
    return (
      <AuthFrame title="正在验证授权请求…">
        <LoadingMark className="mt-8" decorative />
      </AuthFrame>
    );
  }
  if (clientQuery.isError && mayPass(clientQuery.error)) {
    return (
      <AuthFrame description="没能连上 PA，请求本身可能没有问题。" title="暂时无法验证授权请求">
        <Button
          className="mt-8 h-11 w-full text-sm md:h-11"
          loading={clientQuery.isFetching}
          onClick={() => void clientQuery.refetch()}
          variant="primary"
        >
          重试
        </Button>
      </AuthFrame>
    );
  }
  if (!verifiedClient) {
    return (
      <AuthFrame description="请关闭此页，从客户端重新发起连接。" title="授权请求无效或已过期" />
    );
  }

  if (answered) {
    return (
      <AuthFrame
        description="结果已交给应用，可以关闭此页。"
        title={
          answered.accepted ? `已允许「${clientName}」访问 PA` : `已拒绝「${clientName}」的请求`
        }
      >
        <Button
          className="mt-8 h-11 w-full text-sm md:h-11"
          onClick={() => window.location.assign(answered.url)}
        >
          应用没有打开？再试一次
        </Button>
      </AuthFrame>
    );
  }

  const permissions = [
    ...parsed.scopes.map(describeOAuthScope),
    ...(parsed.userInfoClaims.length > 0 ? [describeAccountClaims(parsed.userInfoClaims)] : []),
  ];

  return (
    <AuthFrame
      description={account ? `使用你的账号 ${account.email}` : undefined}
      title={
        // When the line is too long it breaks between who asks and what for.
        <>
          <span className="inline-block">允许「{clientName}」</span>
          <span className="inline-block">访问 PA？</span>
        </>
      }
    >
      {permissions.length > 0 ? (
        <ul aria-label="申请的权限" className="mt-6 flex flex-col gap-3 text-sm">
          {permissions.map((permission) => (
            <li className="flex items-start gap-2.5 leading-5" key={permission}>
              <CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-secondary" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{permission}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-6 flex flex-col gap-3 border-trans-10 border-t-0.5 pt-5 text-xs leading-5">
        {parsed.redirectUri ? (
          <p className="text-pretty text-secondary [overflow-wrap:anywhere]">
            应用名称由对方填写。同意后将返回{" "}
            <span className="font-book text-primary">
              {describeRedirectTarget(parsed.redirectUri)}
            </span>
            ，请确认它可信。
          </p>
        ) : null}
        <button
          aria-controls={detailsId}
          aria-expanded={detailsOpen}
          className="pa-focus -mx-1 inline-flex cursor-pointer items-center gap-1 self-start rounded-md px-1 text-secondary hover:text-primary"
          onClick={() => setDetailsOpen((shown) => !shown)}
          type="button"
        >
          请求详情
          <ChevronRightIcon
            aria-hidden="true"
            className={cn("size-3.5 transition-transform", detailsOpen && "rotate-90")}
          />
        </button>
        <div hidden={!detailsOpen} id={detailsId}>
          <MetaList
            className="gap-x-4 gap-y-1.5 leading-5 [&_dd]:text-balance [&_dd]:break-all"
            items={[
              { label: "客户端标识", value: verifiedClient.client_id },
              { label: "返回地址", value: parsed.redirectUri },
            ]}
          />
        </div>
      </div>

      {submitError ? (
        <p className="mt-5 text-negative text-xs leading-5" role="alert">
          {submitError}
        </p>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-2">
        <Button
          className="h-11 text-sm md:h-11"
          disabled={pendingDecision !== null}
          loading={pendingDecision === "deny"}
          onClick={() => void decide(false)}
        >
          拒绝
        </Button>
        <Button
          className="h-11 text-sm md:h-11"
          disabled={pendingDecision !== null}
          loading={pendingDecision === "accept"}
          onClick={() => void decide(true)}
          variant="primary"
        >
          允许访问
        </Button>
      </div>
    </AuthFrame>
  );
}
