import { createHmac } from "node:crypto";
import { emailOTP } from "better-auth/plugins";
import { z } from "zod";
import type { Config } from "../config.ts";
import { ValidationError } from "../platform/errors.ts";
import {
  EMAIL_OTP_LENGTH,
  EMAIL_OTP_RESEND_SECONDS,
  EMAIL_OTP_TTL_SECONDS,
} from "../protocol/accounts.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { createLoginMailer } from "./login_mail.ts";

const SEND = "/api/auth/email-otp/send-verification-otp";
const VERIFY = "/api/auth/sign-in/email-otp";
export const otpRateRules = {
  [SEND.slice("/api/auth".length)]: false,
  [VERIFY.slice("/api/auth".length)]: false,
} as const;
const address = z.string().trim().toLowerCase().pipe(z.email().max(254));
const sendBody = z.strictObject({ email: address, type: z.literal("sign-in") });
const verifyBody = z.strictObject({
  email: address,
  otp: z.string().length(EMAIL_OTP_LENGTH).regex(/^\d+$/),
  oauth_query: z.string().min(1).optional(),
});

/** One bounded window per endpoint, independent of the deployment's NODE_ENV. */
export function sourceLimit(max: number) {
  const sources = new Map<string, { until: number; count: number }>();
  return (request: Request) => {
    const ip = request.headers.get("x-pa-peer-ip") ?? "unknown";
    const now = Date.now();
    let rate = sources.get(ip);
    if (!rate || rate.until <= now) {
      sources.delete(ip);
      if (sources.size >= 2048) sources.delete(sources.keys().next().value!);
      rate = { until: now + 60_000, count: 0 };
      sources.set(ip, rate);
    }
    return ++rate.count > max;
  };
}

export function isLoginPath(mode: Config["authMode"], path: string) {
  return mode === "password"
    ? path === "/api/auth/sign-in/email"
    : path === SEND || path === VERIFY;
}

export function isBanned(banned: boolean, expires: Date | null | undefined) {
  return banned && (!expires || expires.getTime() >= Date.now());
}

export interface LoginDependencies {
  appDb: SqliteDatabase;
  mailer?: ReturnType<typeof createLoginMailer>;
}

const accepted = () => Response.json({ success: true });
const invalid = () => Response.json({ code: "INVALID_OTP" }, { status: 400 });

// Better Auth 1.7 stores all verification purposes together. Touch only its login identifier.
function identifier(email: string) {
  return `sign-in-otp-${email.toLowerCase()}`;
}

export function createLoginPolicy(config: Config, db: SqliteDatabase, deps?: LoginDependencies) {
  const pending = new Map<string, Promise<void>>();
  // A stop/revoke must finish either before verification starts or after the new session exists.
  async function withMemberLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = pending.get(key);
    const { promise, resolve } = Promise.withResolvers<void>();
    pending.set(key, promise);
    try {
      await prior;
      return await fn();
    } finally {
      resolve();
      if (pending.get(key) === promise) pending.delete(key);
    }
  }

  function allowed(email: string) {
    return (
      config.authMode === "password" || config.domains.has(email.slice(email.lastIndexOf("@") + 1))
    );
  }
  function normalizeEmail(email: string) {
    const parsed = address.safeParse(email);
    if (!parsed.success || !allowed(parsed.data)) throw new ValidationError("请填写允许的工作邮箱");
    return parsed.data;
  }
  function revokeCodes(email: string) {
    db.prepare("DELETE FROM verification WHERE identifier=?").run(identifier(email));
  }

  function activeAccount(id: string) {
    const u = db.prepare("SELECT email,banned,banExpires FROM user WHERE id=?").get(id) as
      | { email: string; banned: number | null; banExpires: string | number | null }
      | undefined;
    if (!u || isBanned(!!u.banned, u.banExpires == null ? null : new Date(u.banExpires))) return;
    return u;
  }

  const common = {
    mode: config.authMode,
    normalizeEmail,
    withMemberLock,
    revokeCodes,
    activeAccount,
  };
  if (config.authMode === "password") return { ...common, plugin: undefined, handle: undefined };

  const mailer = deps?.mailer ?? createLoginMailer(config.mail);
  const key = createHmac("sha256", config.authSecret!).update("pa:email-otp:v1").digest();
  const plugin = emailOTP({
    disableSignUp: true,
    otpLength: EMAIL_OTP_LENGTH,
    expiresIn: EMAIL_OTP_TTL_SECONDS,
    allowedAttempts: 5,
    resendStrategy: "rotate",
    storeOTP: { hash: async (otp) => createHmac("sha256", key).update(otp).digest("base64url") },
    async sendVerificationOTP({ email, otp, type }) {
      if (type === "sign-in") void mailer.send(email, otp);
    },
  });

  function memberId(email: string) {
    if (!deps || !allowed(email)) return;
    const row = db.prepare("SELECT id FROM user WHERE email=?").get(email) as
      | { id: string }
      | undefined;
    if (row && deps.appDb.prepare("SELECT 1 FROM user_authorization WHERE user_id=?").get(row.id))
      return row.id;
  }

  function budget(id: string, now: number) {
    db.prepare("DELETE FROM login_attempt WHERE user_id=? AND at_ms<=?").run(id, now - 3600000);
    return db
      .prepare(`SELECT count(*) FILTER (WHERE kind='send') AS sends,
      max(at_ms) FILTER (WHERE kind='send') AS last,
      count(*) FILTER (WHERE kind='failure' AND at_ms>?) AS failures
      FROM login_attempt WHERE user_id=?`)
      .get(now - 900000, id) as { sends: number; last: number | null; failures: number };
  }

  const sendLimited = sourceLimit(120);
  const verifyLimited = sourceLimit(120);
  async function handle(
    req: Request,
    next: (request: Request) => Promise<Response>,
    validateOAuth: (query: string) => Promise<void>,
  ) {
    const sending = new URL(req.url).pathname === SEND;
    if ((sending ? sendLimited : verifyLimited)(req))
      return Response.json(
        { code: "TOO_MANY_REQUESTS" },
        { status: 429, headers: { "Retry-After": "60" } },
      );
    if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return new Response(null, { status: 415 });
    const input = (sending ? sendBody : verifyBody).safeParse(await req.json().catch(() => null));
    if (!input.success)
      return sending ? Response.json({ code: "INVALID_EMAIL" }, { status: 400 }) : invalid();
    const { email } = input.data;
    if ("oauth_query" in input.data && input.data.oauth_query)
      await validateOAuth(input.data.oauth_query);
    if (sending && !(await mailer.available()))
      return Response.json({ code: "MAIL_UNAVAILABLE" }, { status: 503 });
    const id = memberId(email);
    if (!id) return sending ? accepted() : invalid();
    return withMemberLock(id, async () => {
      if (activeAccount(id)?.email !== email) return sending ? accepted() : invalid();
      const now = Date.now();
      const { sends, last, failures } = budget(id, now);
      if (sending) {
        if (
          sends >= 10 ||
          failures >= 10 ||
          (last !== null && now - last < EMAIL_OTP_RESEND_SECONDS * 1000)
        )
          return accepted();
      } else if (failures >= 10) return invalid();

      const headers = new Headers(req.headers);
      headers.delete("content-length");
      const result = await next(
        new Request(req.url, {
          method: "POST",
          headers,
          body: JSON.stringify(input.data),
          signal: req.signal,
        }),
      );
      if (result.ok) {
        if (sending) db.prepare("INSERT INTO login_attempt VALUES(?, 'send', ?)").run(id, now);
        else db.prepare("DELETE FROM login_attempt WHERE user_id=? AND kind='failure'").run(id);
      } else if (!sending && (result.status === 400 || result.status === 403)) {
        const error = (await result
          .clone()
          .json()
          .catch(() => null)) as { code?: string } | null;
        if (error?.code === "INVALID_OTP") {
          if (db.prepare("SELECT 1 FROM verification WHERE identifier=?").get(identifier(email)))
            db.prepare("INSERT INTO login_attempt VALUES(?, 'failure', ?)").run(id, now);
          return invalid();
        }
        if (
          error?.code === "OTP_EXPIRED" ||
          error?.code === "TOO_MANY_ATTEMPTS" ||
          error?.code === "BANNED_USER"
        )
          return invalid();
      }
      return result;
    });
  }
  return { ...common, plugin, handle };
}
