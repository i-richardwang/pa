import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { QueryNote, QueryNotesViewModel } from "./ViewModels.ts";

export function collectQueryNotes(view: QueryNotesViewModel): QueryNote[] {
  const seen = new Set<string>();
  return [
    ...(view.provenance
      ? [
          {
            member: `provenance:${view.id}`,
            title: `${view.view_title ?? "分析结果"}来源与公式`,
            text: `${view.provenance.sources.map((source) => source.title).join("、")}；${view.provenance.formula}`,
          },
        ]
      : []),
    ...(view.display_notes ?? []),
  ].filter((n) => {
    const key = `${n.member}|${n.text}`;
    if (!n.text || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function QueryNotesDetails({ view }: { view: QueryNotesViewModel }) {
  const [open, setOpen] = useState(false);
  const notes = collectQueryNotes(view);
  if (!notes.length) return null;
  return (
    <div>
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-sm"
        onClick={() => setOpen(!open)}
      >
        口径说明
        <ChevronDownIcon className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul className="flex flex-col gap-1 py-2 text-pa-muted text-sm">
          {notes.map((n) => (
            <li key={`${n.member}|${n.text}`}>
              <span className="font-medium text-pa-fg">{n.title}</span>
              {`：${n.text}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
