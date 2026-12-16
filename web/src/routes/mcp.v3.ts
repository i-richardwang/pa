import { handleKernelMcp } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) =>
  handleKernelMcp(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/mcp/v3")({
  server: { handlers: { GET: handle, POST: handle, DELETE: handle, OPTIONS: handle } },
});
