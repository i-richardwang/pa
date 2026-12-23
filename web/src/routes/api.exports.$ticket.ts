import { handleExportDownload } from "@pa/server/protocol";
import { createFileRoute } from "@tanstack/react-router";

const handle = ({ request }: { request: Request }) => handleExportDownload(request);

export const Route = createFileRoute("/api/exports/$ticket")({
  server: { handlers: { GET: handle, OPTIONS: handle } },
});
