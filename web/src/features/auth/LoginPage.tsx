import {
  EMAIL_OTP_LENGTH,
  EMAIL_OTP_RESEND_SECONDS,
  EMAIL_OTP_TTL_SECONDS,
  type SessionInfo,
} from "@pa/server/console-protocol";
import { ProgressNote } from "@pa/result-view";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import { parseAppErrorPayload } from "#/lib/errors";
import { queryRoots } from "#/queries";
import { Input, PasswordInput, Button, Field } from "#/ui/index";
import { AuthFrame } from "./AuthFrame";
import { type OAuthRequest, VerifiedOAuthRequest } from "./VerifiedOAuthRequest";
import { resolveAuthErrorMessage } from "./auth_format";
import { sanitizeRedirect } from "./redirect";

type LoginProps = {
  authMode: NonNullable<SessionInfo["authMode"]>;
  redirect?: string;
  onNavigate?: (target: string) => void;
};

type LoginError = { message: string; field?: "email" | "password" | "otp" };
type Action = "send" | "password" | "otp";

const paths = {
  send: "/api/auth/email-otp/send-verification-otp",
  password: "/api/auth/sign-in/email",
  otp: "/api/auth/sign-in/email-otp",
};
const fallback = {
  send: "暂时无法发送验证码，请稍后重试",
  password: "登录失败，请检查邮箱与密码",
  otp: "登录失败，请检查验证码",
};

// A copied email also contains the issuance time and TTL. Never guess between two codes.
function pastedCode(text: string) {
  const compact = text.trim().replace(/(\d)[^\S\r\n]+(?=\d)/g, "$1");
  if (/^\d*$/.test(compact) && compact.length <= EMAIL_OTP_LENGTH) return compact;
  const codes = compact.match(/\d+/g)?.filter((part) => part.length === EMAIL_OTP_LENGTH);
  return codes?.length === 1 ? codes[0]! : null;
}

function isRedirect(body: unknown): body is { redirect: true; url: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "redirect" in body &&
    body.redirect === true &&
    "url" in body &&
    typeof body.url === "string" &&
    !!body.url
  );
}

export function LoginPage({
  oauth,
  searchStr,
  onRedirect,
  ...props
}: LoginProps & {
  oauth?: boolean;
  searchStr?: string;
  onRedirect?: (url: string) => void;
}): ReactElement {
  if (!oauth) return <LoginForm {...props} />;
  return (
    <VerifiedOAuthRequest searchStr={searchStr} onRedirect={onRedirect}>
      {(request) => <LoginForm key={request.oauthQuery} {...props} request={request} />}
    </VerifiedOAuthRequest>
  );
}

function LoginForm({
  authMode,
  redirect,
  onNavigate,
  request,
}: LoginProps & { request?: OAuthRequest }): ReactElement {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [resendAt, setResendAt] = useState<number>();
  const [error, setError] = useState<LoginError | null>(null);
  const [pending, setPending] = useState<Action>();
  const submitting = useRef<AbortController | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const instructionsId = useId();
  const action = authMode === "password" ? "password" : resendAt ? "otp" : "send";

  useEffect(() => () => submitting.current?.abort(), []);
  useEffect(() => {
    (resendAt ? codeRef : emailRef).current?.focus();
  }, [resendAt]);

  function editEmail(value: string) {
    submitting.current?.abort();
    submitting.current = null;
    setPending(undefined);
    setResendAt(undefined);
    setCode("");
    setEmail(value);
    setError(null);
  }

  async function submit(step: Action, otp = code) {
    if (submitting.current) return;
    const address = email.trim();
    if (!address.includes("@")) {
      setError({ field: "email", message: address ? "请填写有效的邮箱地址" : "请填写邮箱" });
      emailRef.current?.focus();
      return;
    }
    if (step === "password" && !password) {
      setError({ field: "password", message: "请填写密码" });
      passwordRef.current?.focus();
      return;
    }
    if (step === "otp" && otp.length !== EMAIL_OTP_LENGTH) {
      setError({ field: "otp", message: `请输入 ${EMAIL_OTP_LENGTH} 位验证码` });
      codeRef.current?.focus();
      return;
    }
    const controller = new AbortController();
    submitting.current = controller;
    setPending(step);
    setError(null);

    let navigating = false;
    try {
      const response = await fetch(paths[step], {
        method: "POST",
        signal: controller.signal,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: address,
          ...(step === "send" ? { type: "sign-in" } : step === "otp" ? { otp } : { password }),
          ...(step !== "send" && request ? { oauth_query: request.oauthQuery } : {}),
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (step === "otp" && response.status === 400) setCode("");
        setError({ message: resolveAuthErrorMessage(body, fallback[step], response.status) });
        return;
      }
      if (step === "send") {
        setEmail(address);
        setCode("");
        setResendAt(Date.now() + EMAIL_OTP_RESEND_SECONDS * 1000);
        return;
      }
      // Clear every account-scoped cache before the next route reads a session.
      for (const queryKey of [queryRoots.subjectData, queryRoots.admin, queryRoots.session])
        queryClient.removeQueries({ queryKey });
      if (request) {
        if (!isRedirect(body)) {
          setCode("");
          setError({ message: "未收到有效的授权地址，请从客户端重新连接" });
          return;
        }
        request.redirect(body.url, true);
      } else {
        const target = sanitizeRedirect(redirect);
        if (onNavigate) await onNavigate(target);
        else window.location.assign(target);
      }
      navigating = true;
    } catch (caught) {
      if (!controller.signal.aborted)
        setError({
          message:
            parseAppErrorPayload(caught)?.message ??
            (step === "send" ? "发送失败，请检查网络连接后重试" : "登录失败，请检查网络连接后重试"),
        });
    } finally {
      if (!controller.signal.aborted && !navigating) {
        submitting.current = null;
        setPending(undefined);
        if (step === "otp") codeRef.current?.focus();
      }
    }
  }

  function enterCode(digits: string | null) {
    if (submitting.current) return;
    if (digits === null) {
      setError({ field: "otp", message: `请只粘贴一组 ${EMAIL_OTP_LENGTH} 位验证码` });
      return;
    }
    setCode(digits);
    setError(null);
    if (digits.length === EMAIL_OTP_LENGTH) void submit("otp", digits);
  }

  const description = error && !error.field ? errorId : undefined;
  return (
    <AuthFrame
      title={action === "otp" ? "输入验证码" : "登录"}
      description={request ? `登录后继续授权给「${request.clientName}」` : undefined}
    >
      <form
        className="mt-6 flex flex-col"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit(action);
        }}
      >
        {resendAt ? (
          <>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">{email}</span>
              <Button
                className="-mr-2 shrink-0"
                size="xs"
                variant="tertiary"
                disabled={pending === "otp"}
                onClick={() => editEmail(email)}
              >
                修改
              </Button>
            </div>
            <p className="mt-1 text-secondary text-xs leading-5" id={instructionsId}>
              最新验证码 {EMAIL_OTP_TTL_SECONDS / 60} 分钟内有效，
              <span className="inline-block">输入 {EMAIL_OTP_LENGTH} 位后自动登录。</span>
            </p>
            <Field
              className="pa-login-field mt-5"
              label="验证码"
              validationMode="onSubmit"
              error={error?.field === "otp" ? <span role="alert">{error.message}</span> : undefined}
            >
              <Input
                aria-describedby={description ? `${instructionsId} ${description}` : instructionsId}
                autoComplete="one-time-code"
                className="tabular-nums [&_input]:text-center [&_input]:text-lg [&_input]:tracking-[0.45em]"
                inputMode="numeric"
                onChange={(event) => {
                  const digits = event.target.value.replace(/\s/g, "");
                  if (/^\d*$/.test(digits) && digits.length <= EMAIL_OTP_LENGTH) enterCode(digits);
                }}
                onPaste={(event) => {
                  event.preventDefault();
                  enterCode(pastedCode(event.clipboardData.getData("text")));
                }}
                readOnly={!!pending}
                ref={codeRef}
                value={code}
              />
            </Field>
          </>
        ) : (
          <Field
            className="pa-login-field"
            label={action === "send" ? "工作邮箱" : "邮箱"}
            validationMode="onSubmit"
            error={error?.field === "email" ? <span role="alert">{error.message}</span> : undefined}
          >
            <Input
              aria-describedby={description}
              autoCapitalize="none"
              autoComplete={action === "send" ? "email" : "username"}
              onChange={(event) => editEmail(event.target.value)}
              readOnly={pending === "password"}
              ref={emailRef}
              type="email"
              value={email}
            />
          </Field>
        )}
        {action === "password" && (
          <Field
            className="pa-login-field mt-4"
            label="密码"
            validationMode="onSubmit"
            error={
              error?.field === "password" ? <span role="alert">{error.message}</span> : undefined
            }
          >
            <PasswordInput
              aria-describedby={description}
              autoComplete="current-password"
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
              readOnly={pending === "password"}
              ref={passwordRef}
              value={password}
            />
          </Field>
        )}
        <div className="flex min-h-7 items-center py-1 text-xs">
          {pending === "otp" && <ProgressNote>正在登录</ProgressNote>}
          {error && !error.field ? (
            <p className="text-negative text-xs leading-5" id={errorId} role="alert">
              {error.message}
            </p>
          ) : null}
        </div>
        {resendAt ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ResendButton
                key={resendAt}
                until={resendAt}
                pending={pending}
                onResend={() => void submit("send")}
              />
              {code.length === EMAIL_OTP_LENGTH && !pending && (
                <Button type="submit" variant="primary">
                  重试登录
                </Button>
              )}
            </div>
            <p className="mt-4 text-secondary text-xs leading-5">
              已开通的邮箱会收到验证码。
              <span className="inline-block">若未收到，请检查垃圾邮件或联系管理员。</span>
            </p>
          </>
        ) : (
          <Button
            className="w-full pointer-coarse:min-h-10"
            size="lg"
            loading={!!pending}
            type="submit"
            variant="primary"
          >
            {action === "send" ? "发送验证码" : "登录"}
          </Button>
        )}
      </form>
    </AuthFrame>
  );
}

function ResendButton({
  until,
  pending,
  onResend,
}: {
  until: number;
  pending?: Action;
  onResend: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const seconds = Math.ceil((until - now) / 1000);
  useEffect(() => {
    if (now >= until) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [now, until]);
  return (
    <Button
      className="-ml-2 tabular-nums"
      variant="tertiary"
      disabled={seconds > 0 || pending === "otp"}
      loading={pending === "send"}
      onClick={onResend}
    >
      {seconds > 0 ? `${seconds} 秒后可重新发送` : "重新发送"}
    </Button>
  );
}
