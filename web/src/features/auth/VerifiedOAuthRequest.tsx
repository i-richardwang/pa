import { ProgressNote } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { PRODUCT_NAME } from "#/lib/page_title";
import { publicOAuthClientQueryOptions } from "#/queries";
import { mayPass } from "#/shared/LoadFailure";
import { Button } from "#/ui/index";
import { AuthFrame } from "./AuthFrame";
import { parseOAuthConsentParams } from "./auth_format";

export type OAuthRequest = ReturnType<typeof parseOAuthConsentParams> & {
  clientName: string;
  redirect: (url: string, accepted: boolean) => void;
};

/** Read the signed query verbatim after hydration. Router serialization can change the bytes. */
export function VerifiedOAuthRequest({
  searchStr,
  children,
  onRedirect = (url) => window.location.assign(url),
}: {
  searchStr?: string;
  onRedirect?: (url: string) => void;
  children: (request: OAuthRequest) => ReactElement;
}): ReactElement {
  const [answered, setAnswered] = useState<{
    query: string;
    accepted: boolean;
    url: string;
    clientName: string;
  }>();
  const [browserSearch, setBrowserSearch] = useState<string>();
  useEffect(() => {
    if (searchStr === undefined) setBrowserSearch(window.location.search);
  }, [searchStr]);
  const rawSearch = searchStr ?? browserSearch;
  const parsed = useMemo(() => parseOAuthConsentParams(rawSearch ?? ""), [rawSearch]);
  const clientQuery = useQuery({
    ...publicOAuthClientQueryOptions({
      client_id: parsed.clientId,
      oauth_query: parsed.oauthQuery,
    }),
    enabled: parsed.isSigned,
  });

  if (answered?.query === parsed.oauthQuery) {
    return (
      <AuthFrame
        description="结果已交给应用，可以关闭此页。"
        title={
          answered.accepted
            ? `已允许「${answered.clientName}」访问 ${PRODUCT_NAME}`
            : `已拒绝「${answered.clientName}」的请求`
        }
      >
        <Button
          className="mt-8 h-11 w-full text-sm md:h-11"
          onClick={() => onRedirect(answered.url)}
        >
          应用没有打开？再试一次
        </Button>
      </AuthFrame>
    );
  }

  const verifiedClient =
    parsed.isSigned && clientQuery.isSuccess && clientQuery.data.client_id === parsed.clientId
      ? clientQuery.data
      : null;
  if (rawSearch === undefined || (parsed.isSigned && clientQuery.isPending)) {
    return <AuthFrame title={<ProgressNote>正在验证授权请求</ProgressNote>} />;
  }
  if (clientQuery.isError && mayPass(clientQuery.error)) {
    return (
      <AuthFrame
        description={`没能连上 ${PRODUCT_NAME}，请求本身可能没有问题。`}
        title="暂时无法验证授权请求"
      >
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

  const clientName = verifiedClient.client_name?.trim() || parsed.clientId;
  function redirect(url: string, accepted: boolean) {
    onRedirect(url);
    // Native app callbacks leave this tab open, including when login skips a remembered consent.
    if (URL.canParse(url) && !/^https?:$/i.test(new URL(url).protocol))
      setAnswered({ query: parsed.oauthQuery, clientName, accepted, url });
  }
  return children({ ...parsed, clientName, redirect });
}
