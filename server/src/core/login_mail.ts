import { PRODUCT_NAME } from "@pa/kernel/protocol";
import { createTransport } from "nodemailer";
import { z } from "zod";
import { EMAIL_OTP_TTL_SECONDS } from "../protocol/accounts.ts";

export function readLoginMailConfig(env: Record<string, string | undefined>) {
  const host = env.PA_SMTP_HOST?.trim();
  const from = env.PA_SMTP_FROM?.trim();
  const port = env.PA_SMTP_PORT?.trim() || "587";
  const user = env.PA_SMTP_USER?.trim();
  const pass = env.PA_SMTP_PASSWORD;
  if (!host || !z.union([z.hostname(), z.ipv4(), z.ipv6()]).safeParse(host).success)
    throw new Error("PA_SMTP_HOST 须为邮件服务器主机名或 IP 地址");
  if (!from || !z.email().safeParse(from).success) throw new Error("PA_SMTP_FROM 须为发件邮箱地址");
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error("PA_SMTP_PORT 须为 1 到 65535 之间的整数");
  if (Boolean(user) !== Boolean(pass))
    throw new Error("PA_SMTP_USER 和 PA_SMTP_PASSWORD 须同时配置或同时留空");
  return { host, from, port: Number(port), auth: user && pass ? { user, pass } : undefined };
}

type MailConfig = ReturnType<typeof readLoginMailConfig>;

type Deliver = (message: { to: string; subject: string; text: string }) => Promise<unknown>;

function smtp(config: MailConfig) {
  const { host, port, auth } = config;
  const transport = createTransport({
    host,
    port,
    auth,
    pool: true,
    maxConnections: 5,
    maxRequeues: 0,
    maxMessages: 1,
    forceAuth: !!auth,
    secure: port === 465,
    requireTLS: port !== 465,
    tls: { rejectUnauthorized: true },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 5000,
  });
  const deliver: Deliver = (message) =>
    transport.sendMail({
      from: { name: PRODUCT_NAME, address: config.from },
      ...message,
      textEncoding: "base64",
      signal: AbortSignal.timeout(10_000),
    });
  return { deliver, verify: () => transport.verify() };
}

// Only failures of the shared gateway pause all deliveries. Never log raw SMTP
// responses, which may include a recipient, message contents or credentials.
const gatewayErrors = new Set([
  "EAUTH",
  "EDNS",
  "ETLS",
  "ECONNECTION",
  "ESOCKET",
  "ETIMEDOUT",
  "EABORT",
]);

export function createLoginMailer(
  config: MailConfig,
  gateway: { deliver: Deliver; verify: () => Promise<unknown> } = smtp(config),
  now = Date.now,
) {
  // Verify the shared gateway without a recipient. A timeout only expires the
  // cached result, it cannot turn a failed gateway back into a healthy one.
  let healthy = false;
  let checkAfter = 0;
  let checking: Promise<boolean> | undefined;
  const checkInterval = 30_000;
  function failure(error: unknown, start: number, probing = false) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    const shared = code && gatewayErrors.has(code);
    if (probing || shared) {
      healthy = false;
      checkAfter = now() + checkInterval;
    }
    console.warn(`${PRODUCT_NAME} 登录邮件投递失败`, {
      reason: shared ? code : probing ? "GATEWAY" : "DELIVERY",
      durationMs: now() - start,
    });
  }
  async function probe() {
    const start = now();
    try {
      await gateway.verify();
      healthy = true;
      checkAfter = now() + checkInterval;
    } catch (error) {
      failure(error, start, true);
    }
    return healthy;
  }
  return {
    async available() {
      if (now() < checkAfter) return healthy;
      checking ??= probe().finally(() => {
        checking = undefined;
      });
      return checking;
    },
    async send(email: string, otp: string): Promise<void> {
      const start = now();
      const time = new Date(start).toISOString().slice(0, 19).replace("T", " ");
      try {
        await gateway.deliver({
          to: email,
          subject: `${PRODUCT_NAME} 登录验证码`,
          text: [
            `请在 ${PRODUCT_NAME} 登录页输入以下验证码，请勿转发或告知他人。`,
            "",
            otp,
            "",
            `发码时间 ${time} UTC，${EMAIL_OTP_TTL_SECONDS / 60} 分钟内有效。`,
            "如收到多封邮件，请使用发码时间最新的一封。若非本人操作，请忽略此邮件。",
          ].join("\n"),
        });
      } catch (error) {
        failure(error, start);
      }
    },
  };
}
