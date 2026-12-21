import { randomUUID } from "node:crypto";
import { PlatformError } from "@pa/server/errors";
import { limitRequestBody } from "srvx/body-limit";
import { applySecurityHeaders, REQUEST_BODY_LIMIT } from "@pa/server/protocol";
import { peerAddress, clientIp, parseTrustedProxies } from "@pa/server/trusted-proxies";
import handler from "@tanstack/react-start/server-entry";
import type { ServerRequest } from "srvx";

const trustedProxies = parseTrustedProxies(process.env.PA_TRUSTED_PROXIES);

export default {
  async fetch(request: ServerRequest, options?: { clientAddress?: string }) {
    const address =
      options?.clientAddress ??
      clientIp(
        request.runtime?.node?.req.socket.remoteAddress,
        request.headers.get("x-forwarded-for") ?? undefined,
        trustedProxies,
      );
    request.headers.delete("x-pa-peer-ip");

    const requestId = randomUUID();
    let response: Response;
    try {
      response = await peerAddress.run(address, () =>
        handler.fetch(
          limitRequestBody(request, REQUEST_BODY_LIMIT, {
            createError: () => new PlatformError(413, "请求内容超过大小限制"),
          }),
        ),
      );
    } catch (error) {
      console.error("Request failed", requestId, error);
      response = new Response("Internal server error", { status: 500 });
    }
    const headers = new Headers(response.headers);
    headers.set("X-Request-Id", requestId);
    // SSR and server functions can both return viewer-specific data.
    applySecurityHeaders(headers);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
