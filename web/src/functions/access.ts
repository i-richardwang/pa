import { adminOnly } from "@pa/server/contracts";
import { getSharedRuntime } from "@pa/server/runtime";
import { getRequest, getRequestHeaders } from "@tanstack/react-start/server";

/**
 * The shared runtime and the caller resolved from the session cookie; `admin` gates the call.
 * The request signal aborts when the browser cancels or disconnects.
 */
export async function access(role?: "admin") {
  const runtime = await getSharedRuntime();
  const principal = await runtime.identity.session(getRequestHeaders());
  if (role === "admin") adminOnly(principal);
  return { runtime, principal, signal: getRequest().signal };
}
