import { LoadingMark, type CardActions, ViewRenderer } from "pa-result-view";
import type { PresentationBlock } from "@charts";
import type { QueryPayload } from "@payload";

// 对应 MCP 资源声明了 prefersBorder: false，卡片外框由本组件自行绘制
export function ResultCard({
  payload,
  presentation,
  status,
  waiting,
  fullscreen,
  actions,
}: {
  payload: QueryPayload | null;
  presentation: PresentationBlock | null;
  status: string;
  waiting: boolean;
  fullscreen: boolean;
  actions: CardActions;
}) {
  const frame = fullscreen ? "mx-auto w-full max-w-5xl" : "";

  if (!payload || !presentation) {
    return (
      <div className={frame}>
        <div className="flex h-44 items-center justify-center rounded-md border border-pa-line bg-pa-bg">
          {waiting ? <LoadingMark /> : <p className="px-4 text-pa-muted">{status}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className={frame}>
      <div className="overflow-hidden rounded-md border border-pa-line bg-pa-bg">
        <ViewRenderer
          payload={payload}
          presentation={presentation}
          actions={actions}
          allRows={fullscreen}
          scene="card"
        />
      </div>
    </div>
  );
}
