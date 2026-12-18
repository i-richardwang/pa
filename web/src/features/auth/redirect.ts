const DEFAULT_AUTH_REDIRECT = "/boards";

const SANITIZE_ORIGIN = "https://pa.invalid";

// 必须经 URL 解析校验同源，不能只做前缀判断（浏览器会将反斜杠与控制字符规范化为外部主机）。
export function sanitizeRedirect(
  raw: string | null | undefined,
  fallback = DEFAULT_AUTH_REDIRECT,
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return fallback;
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return fallback;
  }
  try {
    const parsed = new URL(trimmed, SANITIZE_ORIGIN);
    if (parsed.origin !== SANITIZE_ORIGIN) return fallback;
    if (parsed.pathname === "/login" || parsed.pathname.startsWith("/login/")) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
