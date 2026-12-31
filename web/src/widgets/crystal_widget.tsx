import "./widget.css";
import { configureProtocolLocale, isAttribution, PRODUCT_NAME } from "@pa/kernel/protocol";
import {
  RecordLinks,
  applyDocumentTheme,
  AttributionCard,
  CrystalBoxCard,
  CopyButton,
  LoadingMark,
} from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ResultSurface } from "#/ui/results";
import { copyText } from "#/lib/clipboard";
import {
  createCrystalCard,
  EXPORTING_NOTICE,
  SILENT_STATUS,
  WAITING_STATUS,
} from "./crystal_card.ts";
import { connectHostShell, createHostApp, widgetFrame } from "./host_shell.ts";

const NOTICE_MS = 4000;

configureProtocolLocale();
const app = createHostApp(`${PRODUCT_NAME} 分析结果`);
const card = createCrystalCard(app, { copyText, download: { document, url: URL } });

function HostedCrystalWidget() {
  const state = card.store.use();
  const notice = state.actionNotice;
  useEffect(() => {
    if (!notice || notice === EXPORTING_NOTICE) return;
    const timer = setTimeout(
      () =>
        card.store.set((current) =>
          current.actionNotice === notice ? { actionNotice: null } : {},
        ),
      NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [notice]);

  const frame = widgetFrame(state);
  const awaiting = !state.error && (state.busy || state.status === WAITING_STATUS);
  if (!state.payload)
    return (
      <div {...frame}>
        <div
          role={state.error ? "alert" : "status"}
          className={
            state.status === SILENT_STATUS
              ? "inline-flex self-start rounded-full bg-surface-primary px-3 py-1 text-xs text-secondary"
              : `rounded-xl border border-trans-10 bg-surface-primary px-4 py-8 text-center text-xs ${state.error ? "text-negative" : "text-secondary"}`
          }
        >
          {awaiting && <LoadingMark className="mb-3" decorative />}
          <p>{state.status || WAITING_STATUS}</p>
          {state.error && <p className="mt-1 text-secondary">可以在对话里让 AI 重试或换个范围。</p>}
        </div>
      </div>
    );
  const host = card.host(state);
  const sync = state.contextSync;
  return (
    <div {...frame} data-editor-frame>
      {isAttribution(state.payload) ? (
        <AttributionCard
          onExplore={host.onExplore}
          attribution={state.payload}
          host={host}
          key={state.delivery}
        />
      ) : (
        <CrystalBoxCard
          surface={{ kind: "inline", bounded: frame.style.maxHeight !== undefined }}
          supplement={
            state.records && (
              <RecordLinks
                payload={state.payload}
                cells={state.records}
                open={host.openRecordsLink}
              />
            )
          }
          drillPath={state.visit?.drillPath}
          host={host}
          key={state.delivery}
          payload={state.payload}
          visitKey={state.visit ?? state.payload}
        />
      )}
      {sync && (
        <div
          className={
            sync.status === "pending"
              ? "sr-only"
              : "pa-result-sheet sticky bottom-0 mt-1 flex shrink-0 flex-wrap items-center justify-center gap-x-2 px-2 py-1 text-secondary text-xs"
          }
          data-context-sync={sync.status}
        >
          {sync.status === "pending" ? (
            <span role="status">正在同步到对话…</span>
          ) : (
            <>
              <span role="status">
                {sync.status === "unsupported" ? "当前对话不支持同步" : "未能确认对话同步"}
              </span>
              <CopyButton name="当前结果引用" text={() => sync.reference} copyText={copyText} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

void connectHostShell(app, card.store, { ...card.lifecycle, onTheme: applyDocumentTheme });
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Widget root element #root not found");
createRoot(rootElement).render(
  <StrictMode>
    <ResultSurface>
      <HostedCrystalWidget />
    </ResultSurface>
  </StrictMode>,
);
