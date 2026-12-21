import { handleMcp } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) => handleMcp(request);

export const Route = createFileRoute("/mcp")({
  server: { handlers: { GET: handle, POST: handle, DELETE: handle, OPTIONS: handle } },
});
