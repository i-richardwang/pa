import "./widget.css";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { applyDocumentTheme, CrystalBoxCard } from "@pa/result-view";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { copyText } from "#/lib/clipboard";
import {
  createCrystalCard,
  EXPORTING_NOTICE,
  SILENT_STATUS,
  WAITING_STATUS,
} from "./crystal_card.ts";
import { connectHostShell, createHostApp, safeAreaPaddingStyle } from "./host_shell.ts";

const NOTICE_MS = 4000;

configureProtocolLocale();
const app = createHostApp("PA 分析结果");
const card = createCrystalCard(app, { copyText, download: { document, url: URL } });

function HostedCrystalWidget() {
  const state = card.store.use();
  const fullscreen = state.displayMode === "fullscreen";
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

  const dims = state.containerDimensions;
  const maxHeight = dims && ("height" in dims ? dims.height : dims.maxHeight);
  const frame = fullscreen ? "mx-auto h-dvh w-full max-w-5xl overflow-auto p-4" : "";
  const style = {
    ...safeAreaPaddingStyle(state.safeAreaInsets),
    maxWidth: dims && ("width" in dims ? dims.width : dims.maxWidth),
    maxHeight,
    // 只有宿主限定了高度才需要内部滚动；仅限定宽度时卡片按内容自然撑高。
    overflow: maxHeight === undefined ? undefined : "auto",
  } as const;
  if (!state.payload)
    return (
      <div className={frame} style={style}>
        <p
          role={state.error ? "alert" : "status"}
          className={
            state.status === SILENT_STATUS
              ? "inline-flex rounded-full bg-surface-primary px-3 py-1 text-xs text-secondary"
              : `rounded-xl border border-trans-10 bg-surface-primary px-4 py-8 text-center text-xs ${state.error ? "text-negative" : "text-secondary"}`
          }
        >
          {state.status || WAITING_STATUS}
        </p>
      </div>
    );
  return (
    <div className={frame} style={style}>
      <CrystalBoxCard key={state.delivery} payload={state.payload} host={card.host(state)} />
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
