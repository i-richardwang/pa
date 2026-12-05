import { adminOnly, authorOnly } from "@pa/server/contracts";
import { getSharedRuntime } from "@pa/server/runtime";
import { getRequestHeaders } from "@tanstack/react-start/server";

export async function access(role?: "analyst" | "admin") {
  const runtime = await getSharedRuntime();
  const principal = await runtime.identity.session(getRequestHeaders());
  if (role === "admin") adminOnly(principal);
  if (role === "analyst") authorOnly(principal);
  return { services: runtime.services, auth: runtime.auth, principal };
}
