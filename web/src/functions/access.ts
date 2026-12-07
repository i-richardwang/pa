import { adminOnly, authorOnly } from "@pa/server/contracts";
import { getSharedRuntime } from "@pa/server/runtime";
import { getRequest, getRequestHeaders } from "@tanstack/react-start/server";

export async function access(role?: "analyst" | "admin") {
  const runtime = await getSharedRuntime();
  const principal = await runtime.identity.session(getRequestHeaders());
  if (role === "admin") adminOnly(principal);
  if (role === "analyst") authorOnly(principal);
  // 请求的 signal 在客户端取消或断开连接时中止。
  return { services: runtime.services, auth: runtime.auth, principal, signal: getRequest().signal };
}
