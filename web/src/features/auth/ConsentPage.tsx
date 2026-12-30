import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { cn } from "#/lib/cn";
import { parseAppErrorPayload } from "#/lib/errors";
import { PRODUCT_NAME } from "#/lib/page_title";
import { sessionQueryOptions } from "#/queries";
import { Button, MetaList } from "#/ui/index";
import { AuthFrame } from "./AuthFrame";
import { type OAuthRequest, VerifiedOAuthRequest } from "./VerifiedOAuthRequest";
import {
  describeAccountClaims,
  describeOAuthScope,
  describeRedirectTarget,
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
  return (
    <VerifiedOAuthRequest searchStr={searchStr} onRedirect={onRedirect}>
      {(request) => <ConsentForm key={request.oauthQuery} parsed={request} />}
    </VerifiedOAuthRequest>
  );
}

function ConsentForm({ parsed }: { parsed: OAuthRequest }): ReactElement {
  const { clientName } = parsed;
  const account = useQuery(sessionQueryOptions).data?.principal;

  const [pendingDecision, setPendingDecision] = useState<"accept" | "deny" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();

  async function decide(accept: boolean): Promise<void> {
    if (pendingDecision !== null) return;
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
        parsed.redirect(payload.url, accept);
        return;
      }
      setSubmitError("未收到有效的回调地址，请从客户端重新连接");
      setPendingDecision(null);
    } catch (caught) {
      setSubmitError(parseAppErrorPayload(caught)?.message ?? "提交失败，请重试或从客户端重新连接");
      setPendingDecision(null);
    }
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
          <span className="inline-block text-balance">允许「{clientName}」</span>
          <span className="inline-block">访问 {PRODUCT_NAME}？</span>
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
          className="-mx-1 inline-flex cursor-pointer items-center gap-1 self-start rounded-md px-1 text-secondary hover:text-primary"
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
              { label: "客户端标识", value: parsed.clientId },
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
