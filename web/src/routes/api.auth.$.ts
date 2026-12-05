import { handleAuth } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) =>
  handleAuth(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handle, POST: handle, OPTIONS: handle } },
});
