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
      ["/healthz", "/readyz", "/login", "/mcp"].includes(pathname) ||
      ["/.well-known/", "/api/auth/", "/export/"].some((prefix) => pathname.startsWith(prefix))
    )
      return next();
    const runtime = await getSharedRuntime();
    if (runtime.auth) {
      try {
        await runtime.identity.session(request.headers);
      } catch (error) {
        if (!(error instanceof UnauthorizedError)) throw error;
        if (request.method !== "GET" && request.method !== "HEAD")
          return Response.json({ code: "UNAUTHORIZED", message: error.message }, { status: 401 });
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

export const startInstance = createStart(() => ({
  requestMiddleware: [requireSameOriginServerFunction, requireSession],
  functionMiddleware: [mapBusinessErrors],
}));
