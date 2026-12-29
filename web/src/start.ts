import { browserSession } from "./functions/access";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { UnauthorizedError } from "@pa/server/errors";
import { getSharedRuntime } from "@pa/server/runtime";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { mapBusinessErrors } from "./functions/errors";

const requireSameOriginServerFunction = createCsrfMiddleware({
  filter: ({ handlerType }) => handlerType === "serverFn",
});

const requireSession = createMiddleware().server(
  async ({ request, pathname, handlerType, next }) => {
    if (
      handlerType === "serverFn" ||
      // Protocol routes authenticate themselves and answer with JSON or JSON-RPC envelopes.
      ["/healthz", "/readyz", "/login", "/mcp"].includes(pathname) ||
      ["/.well-known/", "/api/auth/", "/api/agent/", "/api/exports/"].some((prefix) =>
        pathname.startsWith(prefix),
      )
    )
      return next();
    const runtime = await getSharedRuntime();
    if (runtime.auth) {
      try {
        await runtime.lifecycle.run(() => browserSession(runtime.identity, request.headers));
      } catch (error) {
        if (!(error instanceof UnauthorizedError)) throw error;
        if (request.method !== "GET" && request.method !== "HEAD")
          return Response.json(
            { error: { code: "UNAUTHORIZED", message: error.message } },
            { status: 401 },
          );
        const url = new URL(request.url);
        return new Response(null, {
          status: 302,
          headers: {
            Location: `/login?${new URLSearchParams({ redirect: url.pathname + url.search })}`,
          },
        });
      }
    }
    return next();
  },
);

const runServerFunction = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const runtime = await getSharedRuntime();
  return runtime.lifecycle.run(() => next());
});

export const startInstance = createStart(() => {
  configureProtocolLocale();
  return {
    requestMiddleware: [requireSameOriginServerFunction, requireSession],
    functionMiddleware: [mapBusinessErrors, runServerFunction],
  };
});
