import { handleAgentTurns } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) => handleAgentTurns(request);

export const Route = createFileRoute("/api/agent/$")({
  server: { handlers: { GET: handle, POST: handle, OPTIONS: handle } },
});
