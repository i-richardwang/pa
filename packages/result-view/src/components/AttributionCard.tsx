import type { AttributionPayload } from "@pa/kernel/protocol";
import type { CardHost } from "../card_host.ts";
import { Maximize2, Minimize2, ExternalLink } from "lucide-react";
import { IconButton } from "./IconButton.tsx";
import { ActionButton } from "./ActionButton.tsx";
import { useCardLayout } from "./CardSurface.tsx";
import { AttributionPanel } from "./AttributionPanel.tsx";
import { ActionFeedback, CardTitle } from "./CardHeader.tsx";

/** An attribution on a surface of its own, away from the card it explains. */
export function AttributionCard({
  attribution,
  host,
  embedded = false,
  initialDimension,
  onOpenBase,
  onExplore,
  stale,
}: {
  attribution: AttributionPayload;
  host: Pick<CardHost, "busy" | "feedback" | "explain" | "fullscreen" | "isolatePreview">;
  embedded?: boolean;
  initialDimension?: string;
  onOpenBase?: () => void;
  onExplore?: (id: string, dimension?: string) => void;
  stale?: boolean;
}) {
  const { fullscreen, toggleFullscreen, article } = useCardLayout(
    attribution.title,
    host,
    embedded,
  );
  function navigate(go: () => void) {
    // A docked conversation stays mounted across navigation. Release its modal focus first.
    if (fullscreen && !host.fullscreen) toggleFullscreen?.();
    go();
  }
  return (
    <article {...article} aria-busy={!!host.busy}>
      <ActionFeedback feedback={host.feedback} />
      <AttributionPanel
        frameTitle={attribution.title}
        attribution={attribution}
        initialDimension={initialDimension}
        explain={host.explain}
        heading={(data, dimension) => (
          <header className="flex flex-wrap items-center gap-2">
            <div className="min-w-[min(8rem,100%)] flex-1">
              <CardTitle title={data.title} badge={data.trust_badge} />
            </div>
            <div className="ml-auto flex items-center gap-1">
              {onOpenBase && (
                <ActionButton
                  label="打开原卡片"
                  icon={<ExternalLink />}
                  onClick={() => navigate(onOpenBase)}
                />
              )}
              {onExplore && (
                <IconButton
                  label="在探索中打开"
                  onClick={() => navigate(() => onExplore(data.run_id, dimension))}
                >
                  <ExternalLink />
                </IconButton>
              )}
              {toggleFullscreen && (
                <IconButton
                  label={fullscreen ? "退出全屏" : `放大查看：${data.title}`}
                  onClick={toggleFullscreen}
                >
                  {fullscreen ? <Minimize2 /> : <Maximize2 />}
                </IconButton>
              )}
            </div>
          </header>
        )}
      />
      {stale && <p className="text-xs text-secondary">数据已更新，这里仍是当时的拆解。</p>}
    </article>
  );
}
