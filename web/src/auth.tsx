import { useState, type FormEvent } from "react";
import { api, safeRedirect, useResource } from "./api.ts";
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
  const details = useResource<{ client_name?: string }>(
    `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(client ?? "")}`,
    !!client,
  );
  const [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  async function decide(accept: boolean) {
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
        <p>{details.data?.client_name ?? client} 请求访问你的人员分析工作区。</p>
        <p>权限范围 · {params.get("scope")}</p>
        <ErrorText error={error} />
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => decide(false)}>
            拒绝
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => decide(true)}>
            允许访问
          </button>
        </div>
      </section>
    </main>
  );
}
