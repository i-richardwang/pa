import { randomUUID } from "node:crypto";
import { PlatformError } from "@pa/server/errors";
import { limitRequestBody } from "srvx/body-limit";
import { applySecurityHeaders, REQUEST_BODY_LIMIT } from "@pa/server/protocol";
import { type Config, readConfig } from "@pa/server/config";
import { clientIp, peerAddress } from "@pa/server/trusted-proxies";
import type { Register } from "@tanstack/react-router";
import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
  type RequestHandler,
} from "@tanstack/react-start/server";
import type { ServerRequest } from "srvx";

export function createWebServer(
  handle: RequestHandler<Register>,
  trustedProxies?: Config["trustedProxies"],
) {
  const handler = createServerEntry<Register>({
    async fetch(request, options) {
      try {
        return await handle(request, options);
      } catch (error) {
        // Start reports uncaught errors as 500s. Only the transport's own disconnect
        // ends this request quietly. Timeouts and unrelated failures still belong to Start.
        const { signal } = request;
        if (
          signal.aborted &&
          error === signal.reason &&
          error instanceof DOMException &&
          error.name === "AbortError"
        )
          return new Response(null, { status: 499 });
        throw error;
      }
    },
  });

  return {
    async fetch(request: ServerRequest) {
      trustedProxies ??= readConfig().trustedProxies;
      const address = clientIp(
        request.ip,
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
}

export default createWebServer(createStartHandler(defaultStreamHandler));
