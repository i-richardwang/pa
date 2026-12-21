import { handleWellKnown } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) => handleWellKnown(request);

export const Route = createFileRoute("/.well-known/$")({
  server: { handlers: { GET: handle, HEAD: handle, OPTIONS: handle } },
});
