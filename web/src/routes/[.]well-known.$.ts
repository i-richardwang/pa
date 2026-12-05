import { handleWellKnown } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) =>
  handleWellKnown(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/.well-known/$")({
  server: { handlers: { GET: handle, HEAD: handle, OPTIONS: handle } },
});
