import { handleAgentStream } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

// The Web Agent streams from the same model-facing tool surface as external MCP agents.
const handle = ({ request }: { request: Request }) =>
  handleAgentStream(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/api/agent/stream")({
  server: { handlers: { POST: handle, OPTIONS: handle } },
});
