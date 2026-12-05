import { handleReadyz } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) =>
  handleReadyz(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/readyz")({
  server: { handlers: { GET: handle } },
});
