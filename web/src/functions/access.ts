import { adminOnly } from "@pa/server/contracts";
import { getSharedRuntime } from "@pa/server/runtime";
import { getRequestHeaders } from "@tanstack/react-start/server";

/** The shared runtime and the caller resolved from the session cookie; `admin` gates the call. */
export async function access(role?: "admin") {
  const runtime = await getSharedRuntime();
  const principal = await runtime.identity.session(getRequestHeaders());
  if (role === "admin") adminOnly(principal);
  return { runtime, principal };
}
