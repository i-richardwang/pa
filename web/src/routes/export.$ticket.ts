import { handleExportDownload } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) =>
  handleExportDownload(request, request.headers.get("x-pa-peer-ip") ?? undefined);

export const Route = createFileRoute("/export/$ticket")({
  server: { handlers: { GET: handle } },
});
