import { periodText } from "@pa/result-view";
import type { BoardView } from "@pa/server/console-protocol";
import type { OrgScope } from "@pa/kernel/protocol";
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
  const facts =
    board.preset === "report"
      ? [PRESET_LABELS.report, latest ? "正在预览最新数据" : "数据已固定"]
      : watermark
        ? [`数据截至 ${periodText(watermark)}`]
        : [];
  if (granted) facts.push(`只含${granted}`);
  facts.push(board.visibility === "shared" ? "团队共享" : "仅自己可见");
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
  watermark,
  latest,
  children,
}: {
  board: BoardView;
  watermark: string | null;
  /** Whether the views are shown on the latest data instead of what they were pinned to. */
  latest: boolean;
  /** The board's filters. */
  children?: ReactNode;
}): ReactElement {
  const granted = useGrantedPart();
  return (
    <header className="flex flex-col pt-8 pb-6 md:pt-12">
      <h1 className="wrap-anywhere font-medium text-2xl text-primary md:text-3xl">{board.title}</h1>
      {board.description ? (
        <p className="mt-2 max-w-3xl text-secondary text-sm leading-6">{board.description}</p>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-trans-10 border-t-0.5 pt-2.5">
        {children}
        <div className="flex items-center gap-2">
          {board.archived ? <Badge>已归档</Badge> : null}
          <p className="text-2xs text-secondary tabular-nums">
            {boardFacts(board, watermark, latest, granted)}
          </p>
        </div>
      </div>
    </header>
  );
}
