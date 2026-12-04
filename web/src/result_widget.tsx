import { createRoot } from "react-dom/client";
import { useCallback, useState } from "react";
import { chartTitles, ViewRenderer, type DrillCell, type Presentation } from "@pa/result-view";
import { inspect, useWidgetHost } from "./widget_host.ts";
import type { Run } from "./api.ts";
import { Records, type RecordOptions } from "./records.tsx";
import { Modal, ErrorText } from "./ui.tsx";
import "./styles.css";
function Result({ run, app }: { run: Run; app: ReturnType<typeof useWidgetHost>["app"] }) {
  const [view, setView] = useState(run.presentation),
    [cell, setCell] = useState<DrillCell>(),
    [error, setError] = useState<unknown>();
  const load = useCallback(
    (options: RecordOptions, signal: AbortSignal) =>
      inspect(app, { run_id: run.run_id, ...cell, ...options }, signal),
    [app, cell, run.run_id],
  );
  const url = new URL(run.explore_url, document.baseURI);
  return (
    <article className="widget">
      <header>
        <strong>分析结果</strong>
        <select
          aria-label="呈现方式"
          value={view.type}
          onChange={(e) =>
            setView({ type: e.target.value as Presentation["type"], preferences: view.preferences })
          }
        >
          {Object.entries(chartTitles).map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
      </header>
      <ViewRenderer result={run.result} presentation={view} scene="card" onDrilldown={setCell} />
      {["https:", "http:"].includes(url.protocol) && (
        <a
          href={url.href}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (app.getHostCapabilities()?.openLinks) {
              e.preventDefault();
              app.openLink({ url: url.href }).catch(setError);
            }
          }}
        >
          在控制台打开精调 ↗
        </a>
      )}
      <ErrorText error={error} />
      {cell && (
        <Modal title="构成记录" onClose={() => setCell(undefined)}>
          <Records load={load} />
        </Modal>
      )}
    </article>
  );
}
function Widget() {
  const { app, payload, error } = useWidgetHost<Run>("PA 分析结果");
  return payload ? (
    <Result key={payload.run_id} run={payload} app={app} />
  ) : (
    <div className="widget">
      <ErrorText error={error} />
      {!error && "正在等待查询结果…"}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Widget />);
