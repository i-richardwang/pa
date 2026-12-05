import type { ExportLink } from "./ViewModels.ts";

export type ViewActions = {
  /** 直接导出 CSV（如控制台工作台与看板）。 */
  exportCsv?: () => Promise<void> | void;
  /** 签名导出链接动作（如 MCP 卡片）。 */
  exportAction?: {
    kind: "download_file" | "open_link";
    run: (link: ExportLink) => Promise<void>;
  };
  copyText?: (text: string) => Promise<void>;
  requestFullscreen?: () => Promise<void>;
  /** 打开口径与数据范围详情。 */
  inspectDetails?: () => void;
  /** 在控制台探索页打开当前分析。 */
  openInExplore?: {
    href?: string;
    run?: () => Promise<void> | void;
  };
};

export type CardActions = ViewActions;
