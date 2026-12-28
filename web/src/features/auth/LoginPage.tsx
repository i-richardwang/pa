import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import { parseAppErrorPayload } from "#/lib/errors";
import { queryKeys, queryRoots } from "#/queries";
import { Field, FieldError, FieldLabel, Input, Magpie, PasswordInput } from "#/ui/index";
import { AuthFrame } from "./AuthFrame";
import { resolveAuthErrorMessage } from "./auth_format";
import { sanitizeRedirect } from "./redirect";

type LoginPageProps = {
  redirect?: string;
  searchStr?: string;
  onNavigate?: (target: string) => void;
};

type SignInResponse = {
  redirect?: boolean;
  url?: string;
};

type LoginError = { message: string; field?: "email" | "password" };

/** What is missing before asking the server; the browser's own bubbles do not follow the theme. */
function missingCredential(email: string, password: string): LoginError | null {
  if (!email.trim()) return { field: "email", message: "请填写邮箱" };
  if (!email.includes("@")) return { field: "email", message: "请填写有效的邮箱地址" };
  if (!password) return { field: "password", message: "请填写密码" };
  return null;
}

function LoginLabel({ children, error }: { children: string; error?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <FieldLabel>{children}</FieldLabel>
      {error && (
        <FieldError match role="alert">
          {error}
        </FieldError>
      )}
    </div>
  );
}

export function LoginPage({ redirect, searchStr, onNavigate }: LoginPageProps): ReactElement {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<LoginError | null>(null);
  const [pending, setPending] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    emailRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const missing = missingCredential(email, password);
    if (missing) {
      setError(missing);
      (missing.field === "email" ? emailRef : passwordRef).current?.focus();
      return;
    }
    setPending(true);
    setError(null);

    try {
      const rawSearch = searchStr ?? (typeof window !== "undefined" ? window.location.search : "");
      const query = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
      const params = new URLSearchParams(query);
      const isOAuthFlow = params.has("sig") && params.has("client_id");

      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          password,
          ...(isOAuthFlow && query ? { oauth_query: query } : {}),
        }),
      });

      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError({
          message: resolveAuthErrorMessage(body, "登录失败，请检查邮箱与密码", response.status),
        });
        setPending(false);
        return;
      }

      const payload = (body ?? {}) as SignInResponse;
      if (isOAuthFlow && payload.redirect && typeof payload.url === "string" && payload.url) {
        if (typeof window !== "undefined") {
          window.location.assign(payload.url);
        }
        return;
      }

      // 清除此前账号或未登录态的缓存，避免 _app beforeLoad 读到过期会话或残留数据。
      queryClient.removeQueries({ queryKey: queryRoots.subjectData });
      queryClient.removeQueries({ queryKey: queryRoots.admin });
      queryClient.removeQueries({ queryKey: queryRoots.session });
      await queryClient.invalidateQueries({ queryKey: queryKeys.session });

      const target = sanitizeRedirect(redirect ?? params.get("redirect"));
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== "undefined") {
        window.location.assign(target);
      }
    } catch (caught) {
      setError({
        message: parseAppErrorPayload(caught)?.message ?? "登录失败，请检查网络连接后重试",
      });
      setPending(false);
    }
  }

  return (
    <AuthFrame title="登录">
      <form className="mt-6 flex flex-col" noValidate onSubmit={handleSubmit}>
        <Field>
          <LoginLabel error={error?.field === "email" ? error.message : undefined}>邮箱</LoginLabel>
          <Input
            aria-describedby={error && !error.field ? errorId : undefined}
            aria-invalid={error?.field === "email" || undefined}
            autoCapitalize="none"
            autoComplete="username"
            onChange={(event) => {
              setEmail(event.target.value);
              setError(null);
            }}
            ref={emailRef}
            type="email"
            value={email}
          />
        </Field>
        <Field className="mt-4">
          <LoginLabel error={error?.field === "password" ? error.message : undefined}>
            密码
          </LoginLabel>
          <PasswordInput
            aria-describedby={error && !error.field ? errorId : undefined}
            aria-invalid={error?.field === "password" || undefined}
            autoComplete="current-password"
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
            ref={passwordRef}
            value={password}
          />
        </Field>
        <div className="flex min-h-7 items-center py-1">
          {error && !error.field ? (
            <p className="text-negative text-xs leading-5" id={errorId} role="alert">
              {error.message}
            </p>
          ) : null}
        </div>
        <Magpie.Button
          className="w-full pointer-coarse:min-h-10"
          size="lg"
          loading={pending}
          type="submit"
          variant="primary"
        >
          登录
        </Magpie.Button>
      </form>
    </AuthFrame>
  );
}
