import "./widget.css";
import { configureProtocolLocale, isAttribution } from "@pa/kernel/protocol";
import { applyDocumentTheme, AttributionCard, CrystalBoxCard } from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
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
const app = createHostApp("PA 分析结果");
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
  if (!state.payload)
    return (
      <div {...frame}>
        <p
          role={state.error ? "alert" : "status"}
          className={
            state.status === SILENT_STATUS
              ? "inline-flex self-start rounded-full bg-surface-primary px-3 py-1 text-xs text-secondary"
              : `rounded-xl border border-trans-10 bg-surface-primary px-4 py-8 text-center text-xs ${state.error ? "text-negative" : "text-secondary"}`
          }
        >
          {state.status || WAITING_STATUS}
        </p>
      </div>
    );
  return (
    <div {...frame}>
      {isAttribution(state.payload) ? (
        <AttributionCard
          attribution={state.payload}
          host={card.host(state)}
          key={state.delivery}
          onMeasure={state.widgetToken === null ? undefined : card.explainMeasure}
        />
      ) : (
        <CrystalBoxCard host={card.host(state)} key={state.delivery} payload={state.payload} />
      )}
    </div>
  );
}

void connectHostShell(app, card.store, { ...card.lifecycle, onTheme: applyDocumentTheme });
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Widget root element #root not found");
createRoot(rootElement).render(
  <StrictMode>
    <HostedCrystalWidget />
  </StrictMode>,
);
