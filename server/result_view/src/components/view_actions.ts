import type { ExportLink } from "../../../src/semantic_core/query_payload.js";

export type CardActions = {
  exportAction?: {
    kind: "download_file" | "open_link";
    run: (link: ExportLink) => Promise<void>;
  };
  copyText?: (text: string) => Promise<void>;
  requestFullscreen?: () => Promise<void>;
};
