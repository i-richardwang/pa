import { randomUUID } from "node:crypto";
import { PlatformError } from "@pa/server/errors";
import { limitRequestBody } from "srvx/body-limit";
import { applySecurityHeaders, REQUEST_BODY_LIMIT } from "@pa/server/protocol";
import { readConfig } from "@pa/server/config";
import { clientIp, peerAddress } from "@pa/server/trusted-proxies";
import handler from "@tanstack/react-start/server-entry";
import type { ServerRequest } from "srvx";

let config: ReturnType<typeof readConfig> | undefined;
/** The client behind the configured proxies, when no front server resolved it already. */
function clientAddressOf(request: ServerRequest) {
  config ??= readConfig();
  return clientIp(
    request.runtime?.node?.req.socket.remoteAddress,
    request.headers.get("x-forwarded-for") ?? undefined,
    config.trustedProxies,
  );
}

export default {
  async fetch(request: ServerRequest, options?: { clientAddress?: string }) {
    const address = options?.clientAddress ?? clientAddressOf(request);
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
