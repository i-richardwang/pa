import { adminOnly } from "@pa/server/contracts";
import type { ExecutionEnvelope } from "@pa/server/kernel";
import { getSharedRuntime, type Runtime } from "@pa/server/runtime";
import { getRequest, appendResponseHeader } from "@tanstack/react-start/server";

export function browserSession(identity: Runtime["identity"], headers: Headers) {
  return identity.session(headers, (cookie) => appendResponseHeader("set-cookie", cookie));
}

/**
 * The shared runtime, the caller resolved from the session cookie and the envelope of this one
 * request; `admin` gates the call. The envelope carries the request signal, so a browser that
 * cancels or disconnects interrupts the kernel query still in flight.
 */
export async function access(role?: "admin") {
  const request = getRequest();
  const runtime = await getSharedRuntime();
  const principal = await browserSession(runtime.identity, request.headers);
  if (role === "admin") adminOnly(principal);
  const envelope: ExecutionEnvelope = { signal: request.signal, channel: "web" };
  return { runtime, principal, envelope };
}
