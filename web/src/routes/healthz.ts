import { handleHealthz } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/healthz")({
  server: { handlers: { GET: handleHealthz } },
});
