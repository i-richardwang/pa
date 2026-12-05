import { useQueryClient } from "@tanstack/react-query";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { getErrorMessage } from "#/lib/errors";
import { queryKeys } from "#/queries";
import { Alert, AlertTitle, Avatar, Button, Form, Input } from "#/ui/index";
import { resolveAuthErrorMessage } from "./auth_format";
import { sanitizeRedirect } from "./redirect";

export type LoginPageProps = {
  redirect?: string;
  searchStr?: string;
  onNavigate?: (target: string) => void;
};

type SignInResponse = {
  redirect?: boolean;
  url?: string;
};

function LoginFloatingField({
  label,
  type,
  value,
  onChange,
  autoComplete,
  inputRef,
  required,
  trailing,
}: {
  label: string;
  type: "email" | "password" | "text";
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  required?: boolean;
  trailing?: ReactNode;
}): ReactElement {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const raised = focused || value.length > 0;

  return (
    <div className="relative w-full">
      <div
        className={cn(
          "flex h-13 w-full items-center rounded-auth border bg-pa-bg transition-colors",
          focused
            ? "border-pa-highlight shadow-[0_0_0_1px_var(--pa-highlight)]"
            : "border-pa-login-input-border",
        )}
      >
        <Input
          autoComplete={autoComplete}
          className="h-full min-w-0 flex-1 bg-transparent px-4 text-base text-pa-fg outline-none"
          id={id}
          onBlur={() => setFocused(false)}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setFocused(true)}
          ref={inputRef}
          required={required}
          type={type}
          unstyled
          value={value}
        />
        {trailing}
      </div>
      <label
        className={cn(
          "pointer-events-none absolute left-3 bg-pa-bg px-1.5 transition-all",
          raised
            ? cn(
                "top-0 -translate-y-1/2 text-xs",
                focused ? "text-pa-highlight" : "text-pa-login-label",
              )
            : "top-1/2 -translate-y-1/2 text-base text-pa-login-label",
        )}
        htmlFor={id}
      >
        {label}
      </label>
    </div>
  );
}

export function LoginPage({ redirect, searchStr, onNavigate }: LoginPageProps): ReactElement {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    emailRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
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
        setError(resolveAuthErrorMessage(body, "登录失败，请检查邮箱与密码。"));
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

      // 清除已缓存的未登录会话，避免 _app beforeLoad 的 ensureQueryData 读到过期缓存而回跳登录页。
      queryClient.removeQueries({ queryKey: queryKeys.session });
      await queryClient.invalidateQueries({ queryKey: queryKeys.session });

      const target = sanitizeRedirect(redirect ?? params.get("redirect"));
      if (onNavigate) {
        onNavigate(target);
      } else if (typeof window !== "undefined") {
        window.location.assign(target);
      }
    } catch (caught) {
      setError(getErrorMessage(caught, "登录失败，请检查网络连接后重试。"));
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-svh w-full flex-col items-center justify-center bg-pa-canvas px-6 py-10">
      <section
        aria-labelledby="login-heading"
        className="w-full max-w-[400px] rounded-xl bg-pa-bg p-10 shadow-login"
      >
        <Avatar aria-hidden="true" className="mb-6" size="lg" tone="ink">
          PA
        </Avatar>
        <h1 className="mb-2 text-[1.5rem] leading-9 font-normal text-pa-fg" id="login-heading">
          欢迎
        </h1>
        <p className="mb-6 text-sm leading-5 text-pa-muted">登录 PA 人员分析工作区以继续。</p>

        <Form className="flex w-full flex-col gap-4" onSubmit={handleSubmit}>
          <LoginFloatingField
            autoComplete="username"
            inputRef={emailRef}
            label="邮箱"
            onChange={setEmail}
            required
            type="email"
            value={email}
          />
          <LoginFloatingField
            autoComplete="current-password"
            label="密码"
            onChange={setPassword}
            required
            trailing={
              <button
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className="pa-focus flex size-13 shrink-0 cursor-pointer items-center justify-center rounded-r-auth text-pa-login-label transition-colors hover:text-pa-fg"
                onClick={() => setShowPassword((visible) => !visible)}
                type="button"
              >
                {showPassword ? (
                  <EyeOffIcon aria-hidden="true" className="size-5" />
                ) : (
                  <EyeIcon aria-hidden="true" className="size-5" />
                )}
              </button>
            }
            type={showPassword ? "text" : "password"}
            value={password}
          />

          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}

          <Button
            className="mt-2 h-13 w-full rounded-auth text-base font-normal"
            loading={pending}
            type="submit"
            variant="filled"
          >
            登录
          </Button>
        </Form>
      </section>
    </main>
  );
}
