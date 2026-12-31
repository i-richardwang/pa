import type { AttributionPayload } from "@pa/kernel/protocol";
import type { CardHost } from "../card_host.ts";
import { ChartColumn, Maximize2, Minimize2, ExternalLink } from "lucide-react";
import { CardToolbar } from "./CardToolbar.tsx";
import { useResultControls } from "./ResultControls.ts";
import { useCardLayout } from "./CardSurface.tsx";
import { AttributionPanel } from "./AttributionPanel.tsx";
import { Receipt } from "./Receipt.tsx";
import { ActionError, CardTitle } from "./CardHeader.tsx";

/** An attribution on a surface of its own, away from the card it explains. */
export function AttributionCard({
  attribution,
  host,
  surface = "inline",
  initialDimension,
  onOpenBase,
  onExplore,
  stale,
}: {
  attribution: AttributionPayload;
  host: Pick<
    CardHost,
    "busy" | "feedback" | "explain" | "fullscreen" | "isolatePreview" | "onAttributionChange"
  >;
  surface?: "page" | "inline" | "tile";
  initialDimension?: string;
  onOpenBase?: () => void;
  onExplore?: (id: string, dimension?: string) => void;
  stale?: boolean;
}) {
  const { ToolbarButton } = useResultControls();
  const { fullscreen, toggleFullscreen, article } = useCardLayout(
    attribution.title,
    host,
    surface === "tile",
  );
  function navigate(go: () => void) {
    // A docked conversation stays mounted across navigation. Release its modal focus first.
    if (fullscreen && !host.fullscreen) toggleFullscreen?.();
    go();
  }
  return (
    <article {...article} aria-busy={!!host.busy}>
      <ActionError feedback={host.feedback} />
      <AttributionPanel
        frameTitle={attribution.title}
        attribution={attribution}
        initialDimension={initialDimension}
        explain={host.explain}
        onAttributionChange={host.onAttributionChange}
        heading={(data, dimension) => (
          <header className="@container flex flex-wrap items-center gap-2">
            <div className="min-w-[min(8rem,100%)] flex-1">
              <CardTitle title={data.title} badge={data.trust_badge} />
            </div>
            {(onOpenBase || onExplore || toggleFullscreen) && (
              <CardToolbar compact={surface !== "page"}>
                {onOpenBase && (
                  <ToolbarButton
                    label="打开原卡片"
                    caption="打开原卡片"
                    icon={<ChartColumn />}
                    onClick={() => navigate(onOpenBase)}
                  />
                )}
                {onExplore && (
                  <ToolbarButton
                    label="在探索中打开"
                    caption="探索"
                    icon={<ExternalLink />}
                    onClick={() => navigate(() => onExplore(data.run_id, dimension))}
                  />
                )}
                {toggleFullscreen && (
                  <ToolbarButton
                    label={fullscreen ? "退出全屏" : `放大查看：${data.title}`}
                    caption={fullscreen ? "退出全屏" : "全屏"}
                    icon={fullscreen ? <Minimize2 /> : <Maximize2 />}
                    onClick={toggleFullscreen}
                  />
                )}
              </CardToolbar>
            )}
          </header>
        )}
      />
      {stale && <p className="text-xs text-secondary">数据已更新，这里仍是当时的拆解。</p>}
      <div className="pointer-events-none sticky bottom-1 z-30 -mt-3 flex h-0 shrink-0 items-end justify-center">
        <Receipt>{host.feedback?.notice}</Receipt>
      </div>
    </article>
  );
}
