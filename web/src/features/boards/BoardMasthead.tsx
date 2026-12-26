import type { BoardView } from "@pa/server/console-protocol";
import { type OrgScope, periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { orgDirectoryQueryOptions, sessionQueryOptions } from "#/queries";
import { PRESET_LABELS } from "#/shared/labels";
import { Badge } from "#/ui/index";
import { onlyOrgName, orgScopeSize } from "./board_model";

/** What a reader needs to know before trusting the numbers, on one line. */
function boardFacts(
  board: BoardView,
  watermark: string | null,
  latest: boolean,
  granted: string | null,
): string {
  const facts: string[] = [];
  if (board.preset === "report") facts.push(PRESET_LABELS.report);
  if (board.tiles.some((tile) => tile.kind === "artifact")) {
    if (latest) facts.push("正在预览最新数据");
    else if (board.preset === "report") facts.push("数据已固定");
    else if (watermark) facts.push(`数据截至 ${periodText(watermark)}（可见数据源最晚一期）`);
  }
  if (granted) facts.push(`只含${granted}`);
  if (!board.archived) facts.push(board.visibility === "shared" ? "团队共享" : "仅自己可见");
  return facts.join(" · ");
}

/**
 * The part of the organization this reader's grant leaves in every number; none when it leaves all
 * of it. Two readers of one board otherwise see different totals under the same title.
 */
function useGrantedPart(): string | null {
  const { data: session } = useQuery(sessionQueryOptions);
  const scope: OrgScope | null = session?.principal?.orgScope ?? null;
  const size = orgScopeSize(scope);
  const directory = useQuery({ ...orgDirectoryQueryOptions, enabled: size > 0 });
  if (size === 0) return null;
  return onlyOrgName(scope, directory.data?.departments) ?? `你有权限的 ${size} 个组织`;
}

export function BoardMasthead({
  board,
  heading,
  watermark,
  latest,
  children,
}: {
  board: BoardView;
  heading: React.Ref<HTMLHeadingElement>;
  watermark: string | null;
  /** Whether the views are shown on the latest data instead of what they were pinned to. */
  latest: boolean;
  /** The board's filters. */
  children?: ReactNode;
}): ReactElement {
  const granted = useGrantedPart();
  return (
    <header className="flex flex-col gap-1.5 pt-4 pb-6 @3xl/board:pt-6">
      <h1 ref={heading} className="wrap-anywhere font-medium text-hero text-ink">
        {board.title}
      </h1>
      {board.description ? (
        <p className="max-w-3xl wrap-anywhere text-body text-ink-soft">{board.description}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-2.5">
        {children}
        <div className="flex min-w-0 items-center gap-2">
          {board.archived ? <Badge>已归档</Badge> : null}
          <p className="wrap-anywhere text-caption text-secondary tabular-nums">
            {boardFacts(board, watermark, latest, granted)}
          </p>
        </div>
      </div>
    </header>
  );
}
