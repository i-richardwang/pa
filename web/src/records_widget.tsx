import { createRoot } from "react-dom/client";
import { useCallback } from "react";
import { inspect, useWidgetHost } from "./widget_host.ts";
import { Records, type RecordOptions } from "./records.tsx";
import type { RecordsPage } from "./api.ts";
import { ErrorText } from "./ui.tsx";
import "./styles.css";
function Widget() {
  const { app, payload, args, error } = useWidgetHost<RecordsPage>("PA 构成记录");
  const load = useCallback(
    (options: RecordOptions, signal: AbortSignal) => inspect(app, { ...args, ...options }, signal),
    [app, args],
  );
  return (
    <main className="widget">
      <h2>构成记录</h2>
      <ErrorText error={error} />
      {payload ? (
        <Records initial={payload} load={args ? load : undefined} />
      ) : (
        !error && "正在等待记录…"
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Widget />);
