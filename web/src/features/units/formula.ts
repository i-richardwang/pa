import type { CaliberFormulaRef } from "@pa/kernel/protocol";

type FormulaPart =
  | { kind: "text" | "operator"; text: string }
  | { kind: "metric"; text: string; id: string };

const TOKEN = /「([^」]+)」|\s([÷×+−=])\s/g;

/**
 * A caliber's formula in parts: the metrics it refers to, which can be opened, and its operators.
 * A quoted name that is not one of `refs`, such as a filter value, stays text with its quotes.
 */
export function formulaParts(formula: string, refs: readonly CaliberFormulaRef[]): FormulaPart[] {
  const parts: FormulaPart[] = [];
  const text = (value: string) => {
    if (!value) return;
    const last = parts.at(-1);
    if (last?.kind === "text") last.text += value;
    else parts.push({ kind: "text", text: value });
  };
  let end = 0;
  for (const match of formula.matchAll(TOKEN)) {
    text(formula.slice(end, match.index));
    end = match.index + match[0].length;
    const [, name, operator] = match;
    const ref = name === undefined ? undefined : refs.find((item) => item.title === name);
    if (operator) parts.push({ kind: "operator", text: operator });
    else if (ref) parts.push({ kind: "metric", text: ref.title, id: ref.unit_id });
    else text(match[0]);
  }
  text(formula.slice(end));
  return parts;
}
