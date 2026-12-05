import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, safeRedirect } from "./api.ts";
import { ErrorText } from "./ui.tsx";
export function Login() {
  const [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const params = new URLSearchParams(location.search);
      const oauth = params.has("sig") && params.has("client_id");
      const response = await api<{ url?: string; redirect?: boolean }>("/api/auth/sign-in/email", {
        email: f.get("email"),
        password: f.get("password"),
        ...(oauth && { oauth_query: location.search.slice(1) }),
      });
      location.replace(
        oauth && response.redirect && response.url
          ? response.url
          : safeRedirect(params.get("redirect")),
      );
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <form onSubmit={submit}>
        <div className="brandmark">PA</div>
        <h1>登录人员分析控制台</h1>
        <label>
          邮箱
          <input type="email" name="email" autoComplete="username" required />
        </label>
        <label>
          密码
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
        <ErrorText error={error} />
        <button type="submit" className="primary" disabled={busy}>
          登录
        </button>
      </form>
    </main>
  );
}
export function Consent() {
  const oauth_query = location.search.slice(1),
    params = new URLSearchParams(oauth_query),
    client = params.get("client_id");
  const signed = !!client && !!params.get("sig");
  const details = useQuery({
    queryKey: ["oauth-consent", oauth_query],
    enabled: signed,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/auth/oauth2/public-client", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: client, oauth_query }),
      });
      if (!response.ok) throw new Error("授权请求未通过验证。");
      const info = await response.json();
      if (info.client_id !== client) throw new Error("授权应用不匹配。");
      return typeof info.client_name === "string" && info.client_name ? info.client_name : "此应用";
    },
  });
  const verified = signed && details.isSuccess;
  const [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  async function decide(accept: boolean) {
    if (!verified) return;
    setBusy(true);
    try {
      const { url } = await api<{ url: string }>("/api/auth/oauth2/consent", {
        accept,
        oauth_query,
      });
      location.assign(url);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <section>
        <div className="brandmark">PA</div>
        <h1>授权 MCP 应用</h1>
        {verified ? (
          <>
            <p>{details.data} 请求访问你的人员分析工作区。</p>
            <p>权限范围 · {params.get("scope")}</p>
          </>
        ) : (
          <p role="status">
            {signed && details.isPending
              ? "正在验证授权请求…"
              : "授权请求无效或已过期，请重新发起授权。"}
          </p>
        )}
        <ErrorText error={error} />
        <div className="actions">
          <button type="button" disabled={busy || !verified} onClick={() => decide(false)}>
            拒绝
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !verified}
            onClick={() => decide(true)}
          >
            允许访问
          </button>
        </div>
      </section>
    </main>
  );
}
