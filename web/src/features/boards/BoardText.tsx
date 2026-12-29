import { isModelText } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { Button, TextMarkdown } from "#/ui/index";
import type { TextTile } from "./board_model";
import { proseType } from "./prose/typography";

/** A text tile. One the agent wrote ages with the data it was based on. */
export function BoardText({
  tile,
  publication,
  onRewrite,
}: {
  tile: TextTile;
  /** Current publication for dynamic pages. Finalized pages keep their pinned versions. */
  publication: string | undefined;
  onRewrite: (() => void) | undefined;
}): ReactElement {
  const authored = tile.authored_publication_version;
  return (
    <>
      <TextMarkdown
        md={tile.markdown_text}
        byModel={isModelText(tile)}
        className={`${proseType} @max-sm/board:[&>p]:text-balance empty:min-h-7 empty:before:text-caption empty:before:text-tertiary empty:before:content-['无可见正文']`}
      />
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
