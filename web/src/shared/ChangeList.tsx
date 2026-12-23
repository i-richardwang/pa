import type { ReactElement } from "react";

/** A change of a derived metric without the diff's own sign, which its wording repeats. */
export const changeText = (change: string): string => change.replace(/^[+~-] /, "");

/** How one definition differs from another, a line to each change. */
export function ChangeList({ changes }: { changes: readonly string[] }): ReactElement {
  return (
    <ul className="flex list-disc flex-col gap-1.5 pl-4 text-xs leading-5">
      {changes.map((change) => (
        <li key={change}>{changeText(change)}</li>
      ))}
    </ul>
  );
}
