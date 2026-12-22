import { adminOnly } from "@pa/server/contracts";
import type { ExecutionEnvelope } from "@pa/server/kernel";
import { getSharedRuntime } from "@pa/server/runtime";
import { getRequest } from "@tanstack/react-start/server";

/**
 * The shared runtime, the caller resolved from the session cookie and the envelope of this one
 * request; `admin` gates the call. The envelope carries the request signal, so a browser that
 * cancels or disconnects interrupts the kernel query still in flight.
 */
export async function access(role?: "admin") {
  const request = getRequest();
  const runtime = await getSharedRuntime();
  const principal = await runtime.identity.session(request.headers);
  if (role === "admin") adminOnly(principal);
  const envelope: ExecutionEnvelope = { signal: request.signal, channel: "web" };
  return { runtime, principal, envelope };
}
