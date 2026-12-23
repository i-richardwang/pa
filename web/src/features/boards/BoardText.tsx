import type { ReactElement } from "react";
import { Button, TextMarkdown } from "#/ui/index";
import type { TextTile } from "./board_model";

/** Body type for text read as part of a page; the shared Markdown styles are sized for cards. */
const PROSE = [
  "max-w-3xl text-sm",
  "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:font-medium [&_h3]:text-2xl",
  "[&_h4]:mt-4 [&_h4]:mb-1.5 [&_h4]:font-medium [&_h4]:text-lg",
  "[&_h5]:mt-3 [&_h5]:mb-1 [&_h5]:font-medium [&_h5]:text-base",
  "[&_h6]:font-medium [&_h6]:text-sm",
  "[&_p]:my-2 [&_p]:text-sm [&_p]:leading-6",
  "[&_ul]:my-2 [&_ul]:text-sm [&_ul]:leading-6 [&_ol]:my-2 [&_ol]:text-sm [&_ol]:leading-6",
  "[&_li]:my-0.5 [&_li]:pl-0.5 [&_li]:marker:text-tertiary [&_li_ul]:my-0 [&_li_ol]:my-0",
  "[&>:first-child]:mt-0 [&>:last-child]:mb-0",
].join(" ");

export function BoardProse({ md, byModel }: { md: string; byModel?: boolean }): ReactElement {
  return <TextMarkdown byModel={byModel} className={PROSE} md={md} />;
}

/** A text tile. One the agent wrote ages with the data it was based on. */
export function BoardText({
  tile,
  publication,
  onRewrite,
}: {
  tile: TextTile;
  /** The publication the charts of a live board read now; none on a report, whose charts are fixed. */
  publication: string | undefined;
  onRewrite: (() => void) | undefined;
}): ReactElement {
  const authored = tile.authored_publication_version;
  return (
    <>
      <BoardProse md={tile.markdown_text} byModel={authored !== undefined} />
      {authored && publication && authored !== publication ? (
        <p
          className="mt-1.5 flex flex-wrap items-center gap-x-1 text-2xs text-yellow-strong"
          data-slot="stale-narrative"
          role="note"
        >
          数据已更新，这段文字还是旧的
          {onRewrite ? (
            <Button onClick={onRewrite} size="xs" variant="tertiary">
              编辑文本
            </Button>
          ) : null}
        </p>
      ) : null}
    </>
  );
}
